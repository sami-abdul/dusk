import { z } from 'zod';
import { isValidProviderOrModel } from '../actions/t3-dispatch.js';
import { EFFORT_PATTERN } from '../services/automation-llm.js';

/** The five onboarding screens, in order. Step numbers in the API are 1-based. */
export const ONBOARDING_STEP_IDS = ['sample', 'connect', 'import', 'connectors', 'alerts'] as const;
export const ONBOARDING_STEP_COUNT = ONBOARDING_STEP_IDS.length;
export type OnboardingStepId = (typeof ONBOARDING_STEP_IDS)[number];

export const onboardingStatusSchema = z.enum(['not_started', 'in_progress', 'completed', 'skipped']);
export type OnboardingStatus = z.infer<typeof onboardingStatusSchema>;

/** `fresh`: the database held no live usage when onboarding first ran. `existing`: it did. */
export const installKindSchema = z.enum(['fresh', 'existing']);
export type InstallKind = z.infer<typeof installKindSchema>;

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
]);
export type MaintenanceModelConfig = z.infer<typeof maintenanceModelConfigSchema>;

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

/** Quiet hours in the operator's own time zone. `timezone: null` reads the times as PKT. */
export const quietHoursConfigSchema = z
  .object({
    enabled: z.boolean(),
    start: clockTime,
    end: clockTime,
    timezone: timeZone.nullable(),
  })
  .strict();
export type QuietHoursConfig = z.infer<typeof quietHoursConfigSchema>;

/** Tier-1 push alerts. Routine agent turns stay muted unless the operator opts in. */
export const alertPreferencesSchema = z
  .object({
    humanBlockingAsks: z.boolean(),
    urgentFailures: z.boolean(),
    routineAgentTurnsMuted: z.boolean(),
  })
  .strict();
export type AlertPreferences = z.infer<typeof alertPreferencesSchema>;

const CLUSTER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,95}$/;
const clusterId = z.string().regex(CLUSTER_ID_RE, 'Invalid workspace id');

// The label shows in the sidebar. Collapse whitespace and refuse control characters.
const clusterLabel = z
  .string()
  .transform((value) => value.normalize('NFKC').replace(/\s+/g, ' ').trim())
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
  .refine((o) => o.mergeInto !== o.clusterId, 'A workspace cannot merge into itself.');
export type WorkspaceClusterOverride = z.infer<typeof workspaceClusterOverrideSchema>;

/** Follows merge chains and reports a cycle, which would make a cluster vanish. */
export function findMergeCycle(overrides: readonly WorkspaceClusterOverride[]): string | null {
  const next = new Map<string, string>();
  for (const o of overrides) if (o.mergeInto) next.set(o.clusterId, o.mergeInto);
  for (const start of next.keys()) {
    const seen = new Set<string>([start]);
    let cursor = next.get(start);
    while (cursor !== undefined) {
      if (seen.has(cursor)) return start;
      seen.add(cursor);
      cursor = next.get(cursor);
    }
  }
  return null;
}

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

export const OAUTH_CONNECTOR_IDS = ['github', 'linear', 'gmail', 'slack'] as const;
export type OAuthConnectorId = (typeof OAUTH_CONNECTOR_IDS)[number];

const uniqueStrings = <T extends string>(values: T[]) => Array.from(new Set(values));

/**
 * What the operator asked for on the connectors screen. Recording intent only: the connectors
 * platform performs any OAuth or MCP import, each behind its own consent step.
 */
export const connectorIntentsSchema = z
  .object({
    reuseT3: z
      .array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,79}$/, 'Invalid MCP id'))
      .max(50)
      .transform(uniqueStrings),
    oauth: z.array(z.enum(OAUTH_CONNECTOR_IDS)).max(OAUTH_CONNECTOR_IDS.length).transform(uniqueStrings),
    mcpFileImportRequested: z.boolean(),
  })
  .strict();
export type ConnectorIntents = z.infer<typeof connectorIntentsSchema>;

export const onboardingPreferencesSchema = z
  .object({
    maintenanceModel: maintenanceModelConfigSchema.nullable(),
    quietHours: quietHoursConfigSchema,
    alerts: alertPreferencesSchema,
    workspaceOverrides: workspaceOverridesSchema,
    connectorIntents: connectorIntentsSchema,
  })
  .strict();
export type OnboardingPreferences = z.infer<typeof onboardingPreferencesSchema>;

/** A fresh copy of the defaults: quiet 22:00 to 08:00, Tier-1 alerts on, routine turns muted. */
export function defaultOnboardingPreferences(): OnboardingPreferences {
  return {
    maintenanceModel: null,
    quietHours: { enabled: true, start: '22:00', end: '08:00', timezone: null },
    alerts: { humanBlockingAsks: true, urgentFailures: true, routineAgentTurnsMuted: true },
    workspaceOverrides: [],
    connectorIntents: { reuseT3: [], oauth: [], mcpFileImportRequested: false },
  };
}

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
  .strict();
export type OnboardingPreferencesPatch = z.infer<typeof onboardingPreferencesPatchSchema>;

export const onboardingStatePatchSchema = onboardingPreferencesPatchSchema
  .extend({
    currentStep: z.number().int().min(1).max(ONBOARDING_STEP_COUNT).optional(),
    mobileNudgeDismissed: z.boolean().optional(),
    /** Optimistic concurrency: reject the write when another tab saved first. */
    expectedVersion: z.number().int().min(0).optional(),
  })
  .strict();
export type OnboardingStatePatch = z.infer<typeof onboardingStatePatchSchema>;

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
  .strict();
export type OnboardingCompleteInput = z.infer<typeof onboardingCompleteSchema>;

export const scanPreviewRequestSchema = z
  .object({
    /** Overrides to preview without saving them (preview mode never writes). */
    workspaceOverrides: workspaceOverridesSchema.optional(),
    /** Skip the short-lived scan cache. */
    refresh: z.boolean().optional(),
  })
  .strict();
export type ScanPreviewRequest = z.infer<typeof scanPreviewRequestSchema>;

export interface WorkspaceCluster {
  id: string;
  /** Name after renames. */
  label: string;
  /** Name Dusk derived from the T3 project. */
  suggestedLabel: string;
  threadCount: number;
  buriedAskCount: number;
  projectCount: number;
  /** Clusters folded into this one by merges. */
  mergedFrom: string[];
}

export interface MaintenanceModelCandidate {
  providerInstanceId: string;
  displayName: string;
  shortBadge: string;
  accentColor: string | null;
  driver: string;
  status: 'ok' | 'limited' | 'signed_out' | 'unknown';
  quota: {
    /** 100 minus the higher of the 5-hour and 7-day usage. Null when the host reports no usage. */
    headroomPct: number | null;
    fiveHourUsedPct: number | null;
    sevenDayUsedPct: number | null;
    exhausted: boolean;
    healthy: boolean;
  };
  models: { id: string; label: string }[];
  recommendedModel: string;
  effortOptionId: string | null;
  effortChoices: { value: string; label: string }[];
  recommendedEffort: string | null;
}

export interface ScanPreviewResult {
  /** `live` read T3 now, `cached` reused a scan from the last few seconds, `synthetic` is a sample. */
  source: 'live' | 'cached' | 'synthetic';
  readOnly: true;
  scannedAt: string;
  t3Connected: boolean;
  totals: {
    userThreads: number;
    buriedAsks: number;
    excluded: {
      subagents: number;
      settled: number;
      archived: number;
      filtered: number;
      total: number;
    };
  };
  clusters: WorkspaceCluster[];
  maintenance: {
    candidates: MaintenanceModelCandidate[];
    smartDefault: MaintenanceModelConfig;
    reason: string;
  };
  notes: string[];
}

export interface MobilePairSession {
  shortCode: string;
  expiresAt: string;
  ttlSeconds: number;
  /** The deep link inside the QR code. */
  payload: string;
  qr: {
    version: number;
    size: number;
    /** One string per row, `1` for a dark module, without the quiet zone. */
    modules: string[];
    svgDataUri: string;
  };
  install: {
    appStore: string | null;
    testFlight: string | null;
    android: string | null;
  };
}

export interface OnboardingStateDto {
  status: OnboardingStatus;
  installKind: InstallKind;
  currentStep: number;
  /** Open onboarding on load: a fresh install, or a replay the operator asked for. */
  shouldAutoStart: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  preferences: OnboardingPreferences;
  committedPreferences: OnboardingPreferences | null;
  mobile: {
    paired: boolean;
    nudgeDismissed: boolean;
    /** Show the sidebar "Pair Dusk Mobile" pill. */
    showPill: boolean;
  };
  environment: {
    localT3Detected: boolean;
    hostLabel: string;
  };
}
