import { z } from 'zod';

/**
 * What T3 says about each provider, cut from `server.getConfig`: its name, its models, its status and
 * sign-in state, and `usageLimits`: windows such as the five-hour session and the week, each with the
 * share used. From sign-in details only status and a price signal leave this file. No sign-in label,
 * type, account detail, path or credential fingerprint leaves it.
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
  /** T3 starts a new thread on this one, unless the person picked another. */
  isDefault?: true;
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
  /** Absent when usage can settle the price. Null when T3 could not verify the destination. */
  fixedPrice?: boolean | null;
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
  isDefault: z.boolean().optional().catch(undefined),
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
  auth: z.object({
    status: z.string().max(40).optional(),
    type: z.string().max(80).optional().catch(undefined),
    endpoint: z.unknown().optional(),
    endpointUnknown: z.boolean().optional().catch(true),
    label: z.string().max(200).optional().catch(undefined),
  }).optional(),
  supportedRuntimeModes: z.array(z.string().max(80)).max(20).optional().catch(undefined),
  usageLimits: z.object({
    windows: z.array(z.unknown()).max(64).optional(),
    needsUsageAccess: z.boolean().optional(),
    unavailable: z.object({ reason: z.string().max(40) }).optional(),
  }).optional(),
});

/** Business and enterprise labels can cover both kinds of billing. Only trust names that settle it. */
function signInPrice(driver: string, auth: z.infer<typeof providerEntry>['auth']): boolean | null | undefined {
  // A subscription can still send its questions to a custom address, outside its allowance.
  if (auth?.endpoint != null) return false;
  if (auth?.endpointUnknown) return null;
  const { type, label = '' } = auth ?? {};
  if (driver === 'claudeAgent' || driver === 'claude') {
    if (type && ['apiKey', 'bedrock', 'cloudProvider', 'customEndpoint'].includes(type)) return false;
    if (/^Claude (Free|Pro|Max|Ultra) Subscription$/.test(label)) return true;
  } else if (driver === 'codex') {
    if (['OpenAI API Key', 'Amazon Bedrock', 'Google Cloud Vertex AI'].includes(label)) return false;
    if (/^ChatGPT (Free|Go|Plus|Pro(?: [0-9]+)?) Subscription$/.test(label)) return true;
  } else if (driver === 'antigravity') {
    if (label === 'Gemini API key' || label === 'Agent Platform') return false;
    if (label === 'Google account') return true;
  }
  return undefined;
}

/** Whether T3 has yet to look at this plan, as in its first seconds, so that it does not know who is signed in. See `installed` below. */
export const unread = (plan: T3ProviderLimits) => plan.status === 'warning' && plan.installed === undefined;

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
      return [{ id: model.data.slug, label: model.data.name, ...(model.data.isDefault ? { isDefault: true as const } : {}), options }];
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
    const fixedPrice = signInPrice(driver, auth);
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
      ...(fixedPrice === undefined ? {} : { fixedPrice }),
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

type PlanLimits = Pick<T3ProviderLimits, 'driver' | 'limits'>;

/** A window that has reset since T3 read it counts as unused. */
const windowsAt = ({ limits }: PlanLimits, now: number) =>
  (limits?.windows ?? []).map((w) => (Date.parse(w.resetsAt ?? '') <= now ? { ...w, usedPercent: 0 } : w));

const isFull = (w: T3UsageWindow) => w.usedPercent >= 100;

/**
 * The windows that limit one model of a plan that can tidy, at `now`: those of the plan as a whole, and those
 * of this model. For Claude that is the week T3 counts for it alone, which has the model in its name, such as
 * `seven_day_fable`, and for Antigravity those of its kind. `oneModel` says that only these are full, so the
 * plan has room for its other models.
 */
export function modelWindows(plan: PlanLimits, model: string, now: number): { windows: T3UsageWindow[]; oneModel: boolean } {
  const all = windowsAt(plan, now);
  if (plan.driver === 'antigravity') {
    const kind = /^gemini/i.test(model) ? /^gemini-/ : /^3p-/;
    const windows = all.filter((w) => !w.someModels || kind.test(w.id ?? ''));
    return { windows, oneModel: windows.some(isFull) && planGroups(plan.driver, all).some((group) => !group.some(isFull)) };
  }
  const [whole] = planGroups(plan.driver, all);
  const name = model.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const own = all.filter((w) => {
    const of = /^seven_day_(.+)/.exec(w.id ?? '')?.[1];
    return of !== undefined && name.includes(of);
  });
  return { windows: [...whole, ...own], oneModel: own.some(isFull) && !whole.some(isFull) };
}

/**
 * The windows that say how much of a plan is left at `now`, and whether some of its models have less.
 * With two kinds of models these are the windows of the kind with more room, or of the one that has
 * room again first.
 */
export function planWindows(plan: PlanLimits, now: number): { windows: T3UsageWindow[]; someLess: boolean } {
  const all = windowsAt(plan, now);
  const used = (group: readonly T3UsageWindow[]) => Math.max(0, ...group.map((w) => w.usedPercent));
  // A full window that does not say when it resets comes last.
  const again = (group: readonly T3UsageWindow[]) => Math.max(...group.filter(isFull).map((w) => Date.parse(w.resetsAt ?? '') || Infinity));
  const [windows] = planGroups(plan.driver, all).sort((a, b) => used(a) - used(b) || again(a) - again(b) || 0);
  return {
    windows,
    someLess: windows.length > 0 && all.some((w) => w.someModels && Math.round(w.usedPercent) > Math.round(used(windows))),
  };
}
