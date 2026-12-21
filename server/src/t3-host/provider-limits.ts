import { z } from 'zod';

/**
 * What T3 says about each provider's health and quota, cut from `server.getConfig`. Each provider
 * carries its status, its sign-in state and `usageLimits`: windows such as the five-hour session
 * and the week, each with the share used. Nothing else in the config is kept, so no account detail,
 * path or credential fingerprint leaves this file.
 */
export interface T3UsageWindow {
  kind: 'session' | 'weekly' | 'monthly' | 'other';
  label: string;
  usedPercent: number;
  resetsAt: string | null;
}

export interface T3ProviderLimits {
  instanceId: string;
  driver: string;
  /** False when the provider is turned off in T3. Null when T3 did not say. */
  enabled: boolean | null;
  /** T3's check: `ready`, `warning`, `error` or `disabled`. */
  status: string | null;
  /** `authenticated`, `unauthenticated` or `unknown`. */
  auth: string | null;
  /** Null when T3 sent no usage for this provider. */
  limits: {
    windows: T3UsageWindow[];
    /** T3 needs the operator's permission to read this provider's usage. */
    needsUsageAccess: boolean;
    /** T3 cannot read usage for this provider: `unsupported` or `probeFailed`. */
    unavailable: 'unsupported' | 'probeFailed' | null;
  } | null;
}

const WINDOW_KINDS = ['session', 'weekly', 'monthly', 'other'] as const;

const usageWindow = z.object({
  kind: z.string().max(40).optional(),
  label: z.string().max(200).optional(),
  usedPercent: z.number().finite(),
  resetsAt: z.string().max(64).nullish(),
});

const providerEntry = z.object({
  instanceId: z.string().min(1).max(200),
  driver: z.string().min(1).max(80),
  enabled: z.boolean().optional(),
  status: z.string().max(40).optional(),
  auth: z.object({ status: z.string().max(40).optional() }).optional(),
  usageLimits: z.object({
    windows: z.array(z.unknown()).max(64).optional(),
    needsUsageAccess: z.boolean().optional(),
    unavailable: z.object({ reason: z.string().max(40) }).optional(),
  }).optional(),
});

/** Reads the providers out of a `server.getConfig` answer. A provider T3 sent in another shape is left out. */
export function parseProviderLimits(raw: unknown): T3ProviderLimits[] {
  const providers = z.object({ providers: z.array(z.unknown()).max(200) }).safeParse(raw);
  if (!providers.success) return [];
  return providers.data.providers.flatMap((item): T3ProviderLimits[] => {
    const parsed = providerEntry.safeParse(item);
    if (!parsed.success) return [];
    const { instanceId, driver, enabled, status, auth, usageLimits } = parsed.data;
    const windows = (usageLimits?.windows ?? []).flatMap((w): T3UsageWindow[] => {
      const win = usageWindow.safeParse(w);
      if (!win.success) return [];
      const kind = WINDOW_KINDS.find((k) => k === win.data.kind) ?? 'other';
      return [{
        kind,
        label: win.data.label ?? kind,
        usedPercent: Math.max(0, Math.min(100, win.data.usedPercent)),
        resetsAt: win.data.resetsAt ?? null,
      }];
    });
    const reason = usageLimits?.unavailable?.reason;
    return [{
      instanceId,
      driver,
      enabled: enabled ?? null,
      status: status ?? null,
      auth: auth?.status ?? null,
      limits: usageLimits
        ? {
            windows,
            needsUsageAccess: usageLimits.needsUsageAccess === true,
            unavailable: reason === 'unsupported' || reason === 'probeFailed' ? reason : null,
          }
        : null,
    }];
  });
}
