import { z } from 'zod';

/**
 * What T3 says about each provider, cut from `server.getConfig`: its name, its models, its status and
 * sign-in state, and `usageLimits`: windows such as the five-hour session and the week, each with the
 * share used. Nothing else in the config is kept, so no account detail, path or credential
 * fingerprint leaves this file.
 */
export interface T3UsageWindow {
  kind: 'session' | 'weekly' | 'monthly' | 'other';
  label: string;
  usedPercent: number;
  resetsAt: string | null;
}

/** A model T3 offers on a provider, with the choices a person has for it, such as the effort. */
export interface T3ProviderModel {
  id: string;
  label?: string;
  options: { id: string; label?: string; options: { id: string; label?: string; isDefault?: boolean }[] }[];
}

export interface T3ProviderLimits {
  instanceId: string;
  driver: string;
  /** The name T3 shows for it. */
  displayName?: string;
  /** False when T3 looked for the provider's program and did not find it. Left out while T3 has not looked. */
  installed?: boolean;
  /** The models T3 offers on it now, without the older ones T3 folds away. */
  models?: T3ProviderModel[];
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

// A name, a model or a choice T3 sends in another shape is left out on its own, never with its provider.
const modelEntry = z.object({
  slug: z.string().min(1).max(200),
  name: z.string().max(200).optional().catch(undefined),
  isLegacy: z.boolean().optional().catch(undefined),
  capabilities: z.object({ optionDescriptors: z.array(z.unknown()).max(64).optional() }).nullish().catch(undefined),
});

const modelOption = z.object({
  id: z.string().min(1).max(80),
  label: z.string().max(200).optional(),
  type: z.literal('select'),
  options: z.array(z.object({
    id: z.string().min(1).max(80), label: z.string().max(200).optional(), isDefault: z.boolean().optional(),
  })).max(64),
}).transform(({ id, label, options }) => ({ id, label, options }));

const providerEntry = z.object({
  instanceId: z.string().min(1).max(200),
  driver: z.string().min(1).max(80),
  displayName: z.string().max(200).optional().catch(undefined),
  installed: z.boolean().optional().catch(undefined),
  models: z.array(z.unknown()).max(500).optional().catch(undefined),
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
    const { instanceId, driver, displayName, enabled, status, auth, usageLimits } = parsed.data;
    const models = (parsed.data.models ?? []).flatMap((m): T3ProviderModel[] => {
      const model = modelEntry.safeParse(m);
      if (!model.success || model.data.isLegacy) return [];
      const options = (model.data.capabilities?.optionDescriptors ?? []).flatMap((o) => modelOption.safeParse(o).data ?? []);
      return [{ id: model.data.slug, label: model.data.name, options }];
    });
    // Before T3 has looked, it calls every program missing and gives a warning. An error is its finding.
    const installed = parsed.data.installed === false && status !== 'error' ? undefined : parsed.data.installed;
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
      ...(displayName ? { displayName } : {}),
      ...(installed === undefined ? {} : { installed }),
      ...(models.length ? { models } : {}),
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
