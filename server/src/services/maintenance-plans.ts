import type { MaintenanceModelCandidate, MaintenanceModelConfig, TidyingModel, TidyingPlans } from '@dusk/shared/types';
import type { T3ProviderLimits } from '../t3-host/provider-limits.js';
import type { SubscriptionStatus } from '../types.js';
import type { ProviderCatalogEntry } from './provider-catalog.js';

/**
 * Which T3 subscription runs background tidying. Setup, Settings and the automation service all ask
 * here, so the plan marked Recommended is the plan a run would move to. Nothing here picks a plan for
 * the person.
 *
 * Quota comes from T3 first: each provider's `usageLimits` windows in `server.getConfig`. The Wattson
 * kit's readings fill in only for a provider T3 gave no numbers for. A plan whose numbers nobody can
 * see is never called out of room; it ranks after plans with known room.
 */

/** Drivers the maintenance runner can call (see services/automation-llm.ts). */
export const MAINTENANCE_DRIVERS = new Set(['claudeAgent', 'claude', 'codex']);
/** Below this much room a plan still serves, but ranks after plans with more. */
export const LOW_ROOM_PCT = 25;

export interface PlanInputs {
  providers: readonly ProviderCatalogEntry[];
  /** This device's T3 providers, or null when T3 gave no answer. */
  t3: readonly T3ProviderLimits[] | null;
  /** Whether this device's T3 is connected here, even when it is offline now. Without it, an answer says so. */
  connected?: boolean;
  /** The kit's readings, the fallback for quota. */
  subscriptions: readonly SubscriptionStatus[];
  canRun: (providerInstanceId: string, driver: string) => boolean;
}

function pickModel(models: ProviderCatalogEntry['models']): ProviderCatalogEntry['models'][number] | undefined {
  const text = (m: { id: string; label: string }) => `${m.id} ${m.label}`;
  return (
    models.find((m) => /haiku|mini|flash|lite|small|nano|fast/i.test(text(m))) ??
    models.find((m) => /sonnet|medium/i.test(text(m))) ??
    models[0]
  );
}

const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

function quotaFor(
  entry: ProviderCatalogEntry,
  t3: T3ProviderLimits | undefined,
  t3Connected: boolean,
  sub: SubscriptionStatus | undefined
): MaintenanceModelCandidate['quota'] {
  let source: 't3' | 'kit' | null = null;
  let used: number[] = [];
  let fiveHour: number | null = null;
  let sevenDay: number | null = null;
  let full: (string | null)[] = [];
  const windows = t3?.limits?.windows ?? [];
  if (windows.length) {
    source = 't3';
    used = windows.map((w) => w.usedPercent);
    fiveHour = windows.find((w) => w.kind === 'session')?.usedPercent ?? null;
    sevenDay = windows.find((w) => w.kind === 'weekly')?.usedPercent ?? null;
    full = windows.filter((w) => w.usedPercent >= 100).map((w) => w.resetsAt);
  } else if (sub && (finite(sub.fiveHourPct) || finite(sub.sevenDayPct))) {
    source = 'kit';
    fiveHour = finite(sub.fiveHourPct) ? sub.fiveHourPct : null;
    sevenDay = finite(sub.sevenDayPct) ? sub.sevenDayPct : null;
    used = [fiveHour, sevenDay].filter(finite);
    if ((fiveHour ?? 0) >= 100) full.push(sub.fiveHourResetsAt);
    if ((sevenDay ?? 0) >= 100) full.push(sub.sevenDayResetsAt);
  }
  // Room comes back once every full window has reset. A window that does not say when leaves it unknown.
  const resets = full.map((at) => Date.parse(at ?? ''));
  const resetsAt = resets.length && resets.every(Number.isFinite) ? new Date(Math.max(...resets)).toISOString() : null;
  const headroomPct = used.length ? Math.max(0, Math.min(100, Math.round(100 - Math.max(...used)))) : null;
  // Out of room means a window is full, not one that rounds to 0% left.
  const exhausted = (used.length > 0 && Math.max(...used) >= 100) || (source !== 't3' && sub?.quotaExhausted === true);

  // T3's own word on the provider wins. Without T3, the kit's sign-in state stands in.
  const signedOut = t3 ? t3.auth === 'unauthenticated' : sub?.state === 'signed_out' || entry.status === 'signed_out';
  const turnedOff = t3?.enabled === false || t3?.status === 'disabled';
  const failing = t3?.status === 'error' || t3?.installed === false;
  const healthy = !signedOut && !turnedOff && !failing && !exhausted;

  let note: string | null = null;
  if (signedOut) note = 'Signed out in T3';
  else if (turnedOff) note = 'Turned off in T3';
  else if (t3?.installed === false) note = 'T3 cannot find its program';
  else if (failing) note = 'T3 reports an error';
  // Out of room says more than a reading that is missing.
  else if (headroomPct === null && !exhausted) {
    if (t3?.limits?.needsUsageAccess) note = 'T3 needs usage access';
    else if (t3?.limits?.unavailable === 'probeFailed') note = 'T3 could not check usage';
    else if (t3?.limits?.unavailable === 'unsupported') note = 'T3 has no usage for it';
    else if (!t3Connected) note = 'Connect T3 to see room';
    else note = 'No usage reading yet';
  }
  return { headroomPct, fiveHourUsedPct: fiveHour, sevenDayUsedPct: sevenDay, exhausted, healthy, source, note, resetsAt };
}

const effortOption = (model: ProviderCatalogEntry['models'][number]) =>
  model.options.find((o) => /effort|reasoning|thinking|thought/i.test(`${o.id} ${o.label}`)) ?? null;

/**
 * A model with the thinking levels it takes. The lightest one T3 lists is the default. "Ultrathink" is
 * a word T3 writes into the prompt, not a level Claude Code takes, so a run could not start with it.
 */
function tidyingModel(model: ProviderCatalogEntry['models'][number]): TidyingModel {
  const option = effortOption(model);
  const values = (option?.values ?? []).filter((v) => v.value !== 'ultrathink');
  return {
    id: model.id,
    label: model.label,
    efforts: values.map((v) => ({ value: v.value, label: v.label })),
    recommendedEffort:
      values.find((v) => v.value === 'low')?.value ??
      values.find((v) => v.value === 'medium')?.value ??
      option?.defaultValue ??
      null,
  };
}

/** Every subscription this device could run tidying on. The lightest model at low effort is the default. */
export function buildMaintenanceCandidates(inputs: PlanInputs): MaintenanceModelCandidate[] {
  const subs = new Map(inputs.subscriptions.map((s) => [s.providerId, s]));
  const t3 = new Map((inputs.t3 ?? []).map((p) => [p.instanceId, p]));
  const out: MaintenanceModelCandidate[] = [];
  for (const entry of inputs.providers) {
    if (!entry.enabled || entry.unused || !entry.models.length) continue;
    if (!MAINTENANCE_DRIVERS.has(entry.driver) || !inputs.canRun(entry.providerInstanceId, entry.driver)) continue;
    const lightest = pickModel(entry.models)!;
    const model = tidyingModel(lightest);
    const quota = quotaFor(entry, t3.get(entry.providerInstanceId), inputs.connected ?? inputs.t3 !== null, subs.get(entry.providerInstanceId));
    out.push({
      providerInstanceId: entry.providerInstanceId,
      displayName: entry.displayName,
      shortBadge: entry.shortBadge,
      accentColor: entry.accentColor,
      driver: entry.driver,
      status: quota.healthy ? 'ok' : quota.note === 'Signed out in T3' || entry.status === 'signed_out' ? 'signed_out' : 'limited',
      quota,
      models: entry.models.map(tidyingModel),
      recommendedModel: model.id,
      recommendedEffort: model.recommendedEffort,
      effortOptionId: effortOption(lightest)?.id ?? null,
      effortChoices: model.efforts,
    });
  }
  return out;
}

function tier(c: MaintenanceModelCandidate): number {
  if (!c.quota.healthy) return 3;
  if (c.quota.headroomPct === null) return 1;
  return c.quota.headroomPct >= LOW_ROOM_PCT ? 0 : 2;
}

/**
 * Plans in the order tidying tries them: known room of at least 25% by room left, then plans whose
 * room is unknown, then plans low on room, then plans that cannot serve. T3's order breaks ties.
 */
export function rankPlans(candidates: readonly MaintenanceModelCandidate[]): MaintenanceModelCandidate[] {
  return candidates
    .map((candidate, index) => ({ candidate, index }))
    .sort(
      (a, b) =>
        tier(a.candidate) - tier(b.candidate) ||
        (b.candidate.quota.headroomPct ?? -1) - (a.candidate.quota.headroomPct ?? -1) ||
        a.index - b.index
    )
    .map(({ candidate }) => candidate);
}

export function candidateChoice(candidate: MaintenanceModelCandidate): MaintenanceModelConfig {
  return { providerInstanceId: candidate.providerInstanceId, model: candidate.recommendedModel, effort: candidate.recommendedEffort };
}

/** The providers to choose from, and whether T3 itself named them. */
export interface PlanCatalog {
  providers: ProviderCatalogEntry[];
  /** False when only T3's files or an older answer were read: T3 may have a plan these do not name. */
  live: boolean;
}

/** What setup and Settings say when the plans did not come from T3 just now: in place of them, or above them. */
export const T3_NOT_CONNECTED = {
  none: 'The T3 on this computer is not connected, so its plans are not listed. Connect it, then press Check again.',
  some: 'The T3 on this computer is not connected, so this list may be out of date. Connect it, then press Check again.',
};
export const T3_NO_ANSWER = {
  none: 'T3 did not send its list of plans. Press Check again in a moment.',
  some: 'T3 did not answer, so this list may be out of date. Press Check again in a moment.',
};
export const T3_SETTINGS_UNREAD =
  "T3's settings file could not be read, so its plans cannot run here. If settings.json is a link, put the file itself in its place, then press Check again.";

export interface PlannerDeps {
  /**
   * `t3` is this device's T3 as it answered over its paired connection, or null. Without it, `fresh`
   * asks T3 for its list again instead of the last answer.
   */
  getCatalog: (fresh: boolean, t3: readonly T3ProviderLimits[] | null) => Promise<PlanCatalog>;
  /** This device's T3 providers with health and quota, or null when T3 is not connected over RPC. */
  t3Limits?: () => Promise<readonly T3ProviderLimits[] | null>;
  /** Whether this device's T3 is connected here, so nothing asks to connect one that is only offline. */
  t3Connected?: () => boolean;
  /** Whether T3's settings file is there and cannot be read, which keeps every plan from running. */
  settingsUnread?: () => boolean;
  listSubscriptions: () => SubscriptionStatus[];
  canRun: (providerInstanceId: string, driver: string) => boolean;
  /**
   * Why no plan may run, such as the T3 data folder now being another profile than this inbox's, or
   * null when plans may run. While it names a reason the planner offers no plan.
   */
  profileProblem?: () => string | null;
  now?: () => number;
  /** The T3 profile the folder on disk names now. T3's answer is reused only for the same profile. */
  profile?: () => string;
  /** How long T3's answer is reused. `server.getConfig` is large, so it is read at most once a minute. */
  t3TtlMs?: number;
}

export class MaintenancePlanner {
  private t3Cache: { at: number; profile: string | null; value: readonly T3ProviderLimits[] | null } | null = null;

  constructor(private readonly deps: PlannerDeps) {}

  /** This device's T3 as it answers now, or null. `old` when it did not and this is its answer from just before. */
  private async t3(fresh: boolean): Promise<{ answer: readonly T3ProviderLimits[] | null; old: boolean }> {
    const now = (this.deps.now ?? Date.now)();
    const profile = this.deps.profile?.() ?? null;
    const last = this.t3Cache;
    const recent = last && last.profile === profile && now - last.at < (this.deps.t3TtlMs ?? 60_000) ? last.value : null;
    if (recent && !fresh) return { answer: recent, old: false };
    let value: readonly T3ProviderLimits[] | null = null;
    try {
      value = (await this.deps.t3Limits?.()) ?? null;
    } catch {
      value = null;
    }
    // Only an answer is kept, so a T3 paired a moment from now is read on the next call.
    if (value) this.t3Cache = { at: now, profile, value };
    return { answer: value ?? recent, old: value === null && recent !== null };
  }

  /**
   * Whether T3 may have this plan although a list it did not send itself does not name it: one that T3
   * has without any settings is only in its own answer.
   */
  mayHave(providerInstanceId: string): boolean {
    return MAINTENANCE_DRIVERS.has(providerInstanceId) && this.canRun(providerInstanceId, providerInstanceId);
  }

  private canRun(providerInstanceId: string, driver: string): boolean {
    try {
      return this.deps.canRun(providerInstanceId, driver);
    } catch {
      return false;
    }
  }

  /**
   * Every plan. `live` says whether T3 named them itself just now. When it did not, `notes` says why
   * they may be out of date, or why there are none. `options.fresh` asks T3 again instead of reusing an
   * answer up to a minute old, as after signing in to a plan there. Never throws.
   */
  async candidates(options: { fresh?: boolean } = {}): Promise<{ candidates: MaintenanceModelCandidate[]; notes: string[]; live: boolean }> {
    const refused = this.deps.profileProblem?.();
    if (refused) return { candidates: [], notes: [refused], live: false };
    const fresh = options.fresh === true;
    const { answer: t3, old } = await this.t3(fresh);
    let catalog: PlanCatalog = { providers: [], live: false };
    try {
      catalog = await this.deps.getCatalog(fresh, t3);
    } catch {
      // The same as no answer: the note below says so.
    }
    let subscriptions: SubscriptionStatus[] = [];
    try {
      subscriptions = this.deps.listSubscriptions();
    } catch {
      // The kit's readings are a fallback. Without them, plans T3 reports no usage for show no room.
    }
    const connected = this.deps.t3Connected?.();
    const candidates = buildMaintenanceCandidates({
      providers: catalog.providers, t3, connected, subscriptions, canRun: (id, driver) => this.canRun(id, driver),
    });
    const live = catalog.live && !old;
    const listed = candidates.length > 0;
    const notes: string[] = [];
    if (!listed && this.deps.settingsUnread?.()) notes.push(T3_SETTINGS_UNREAD);
    else if (!live) notes.push((connected === false ? T3_NOT_CONNECTED : T3_NO_ANSWER)[listed ? 'some' : 'none']);
    return { candidates, notes, live };
  }
}

/**
 * The plans as setup and Settings list them: best first, with the plan in use and the T3 profile they
 * were read under. The profile is read before the plans, so if the folder is replaced meanwhile a pick
 * names the old profile and is refused, never the other way round.
 */
export async function listTidyingPlans(
  planner: MaintenancePlanner,
  read: { profile: () => string; inUse: () => MaintenanceModelConfig | null },
  options: { fresh?: boolean } = {}
): Promise<TidyingPlans> {
  const profile = read.profile();
  const { candidates, notes } = await planner.candidates(options);
  return { candidates: rankPlans(candidates), inUse: read.inUse(), profile, notes };
}
