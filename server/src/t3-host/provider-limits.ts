import { z } from 'zod';

/**
 * What T3 says about each provider, cut from `server.getConfig`: its name, its models, its status and
 * sign-in state, and `usageLimits`: windows such as the five-hour session and the week, each with the
 * share used. Nothing else in the config is kept, so no account detail, path or credential
 * fingerprint leaves this file.
 */
export interface T3UsageWindow {
  /** T3's own name for it, such as `five_hour`. */
  id?: string;
  kind: 'session' | 'weekly' | 'monthly' | 'other';
  label: string;
  usedPercent: number;
  resetsAt: string | null;
  /** It limits some of the plan's models, not all of them. */
  someModels?: true;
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
  /** How much its agents may do without asking, such as `full-access`, where it does not know every choice T3 has. */
  freedoms?: string[];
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
/** The windows T3 has for some models without naming those: Claude's week for one model, and the two kinds of Cursor and Antigravity. */
const FOR_SOME_MODELS = /^(seven_day_|autoPercentUsed$|apiPercentUsed$|gemini-|3p-)/;

const usageWindow = z.object({
  id: z.string().max(200).optional().catch(undefined),
  modelIds: z.array(z.unknown()).optional().catch(undefined),
  providerIds: z.array(z.unknown()).optional().catch(undefined),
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
  supportedRuntimeModes: z.array(z.string().max(80)).max(20).optional().catch(undefined),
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
    const { instanceId, driver, displayName, enabled, status, auth, usageLimits, supportedRuntimeModes: freedoms } = parsed.data;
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
      const { id, modelIds, providerIds } = win.data;
      const kind = WINDOW_KINDS.find((k) => k === win.data.kind) ?? 'other';
      return [{
        ...(id === undefined ? {} : { id }),
        kind,
        label: win.data.label ?? kind,
        usedPercent: Math.max(0, Math.min(100, win.data.usedPercent)),
        resetsAt: win.data.resetsAt ?? null,
        ...(modelIds || providerIds || FOR_SOME_MODELS.test(id ?? '') ? { someModels: true as const } : {}),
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
      ...(freedoms?.length ? { freedoms } : {}),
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

/**
 * The windows that limit a plan as a whole, by the rule T3 has for calling one full. Cursor and
 * Antigravity count two kinds of models apart, so such a plan has a group of windows for each kind,
 * and it is full when both are.
 */
function planGroups(driver: string, windows: readonly T3UsageWindow[]): T3UsageWindow[][] {
  const named = (id: RegExp) => windows.filter((w) => id.test(w.id ?? ''));
  const whole = windows.filter((w) => !w.someModels);
  if (driver === 'cursor') {
    const kinds = [named(/^autoPercentUsed$/), named(/^apiPercentUsed$/)];
    return kinds.every((kind) => kind.length) ? kinds : [whole];
  }
  if (driver === 'antigravity') {
    const kinds = [named(/^gemini-/), named(/^3p-/)].filter((kind) => kind.length);
    return kinds.length ? kinds.map((kind) => [...kind, ...whole]) : [whole];
  }
  // A limit on spending beside the plan stops nobody while the plan has windows of its own.
  const beside = driver === 'codex' && named(/^(primary|secondary)$/).length ? 'individual'
    : driver === 'claudeAgent' && named(/^(five_hour|seven_day)$/).length ? 'monthly_spend' : null;
  return [whole.filter((w) => w.id !== beside)];
}

/**
 * The windows that say how much of a plan is left at `now`, and whether some of its models have less.
 * With two kinds of models these are the windows of the kind with more room, or of the one that has
 * room again first. A window that has reset since T3 read it counts as unused.
 */
export function planWindows({ driver, limits }: Pick<T3ProviderLimits, 'driver' | 'limits'>, now: number): { windows: T3UsageWindow[]; someLess: boolean } {
  const all = (limits?.windows ?? []).map((w) => (Date.parse(w.resetsAt ?? '') <= now ? { ...w, usedPercent: 0 } : w));
  const used = (group: readonly T3UsageWindow[]) => Math.max(0, ...group.map((w) => w.usedPercent));
  // A full window that does not say when it resets comes last.
  const again = (group: readonly T3UsageWindow[]) => Math.max(...group.filter((w) => w.usedPercent >= 100).map((w) => Date.parse(w.resetsAt ?? '') || Infinity));
  const [windows] = planGroups(driver, all).sort((a, b) => used(a) - used(b) || again(a) - again(b) || 0);
  return {
    windows,
    someLess: windows.length > 0 && all.some((w) => w.someModels && Math.round(w.usedPercent) > Math.round(used(windows))),
  };
}
