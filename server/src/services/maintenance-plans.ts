import { BRAND } from '@dusk/shared/brand';
import type { MaintenanceModelCandidate, MaintenanceModelConfig } from '@dusk/shared/types';
import type { T3ProviderLimits } from '../t3-host/provider-limits.js';
import type { SubscriptionStatus } from '../types.js';
import type { ProviderCatalogEntry } from './provider-catalog.js';

/**
 * Which T3 subscription runs background tidying. Setup's preview and the automation service both ask
 * here, so the plan setup preselects is the plan a run would use.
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
  /** This device's T3 providers, or null when T3 is not paired over RPC. */
  t3: readonly T3ProviderLimits[] | null;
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
  t3Paired: boolean,
  sub: SubscriptionStatus | undefined
): MaintenanceModelCandidate['quota'] {
  let source: 't3' | 'kit' | null = null;
  let used: number[] = [];
  let fiveHour: number | null = null;
  let sevenDay: number | null = null;
  const windows = t3?.limits?.windows ?? [];
  if (windows.length) {
    source = 't3';
    used = windows.map((w) => w.usedPercent);
    fiveHour = windows.find((w) => w.kind === 'session')?.usedPercent ?? null;
    sevenDay = windows.find((w) => w.kind === 'weekly')?.usedPercent ?? null;
  } else if (sub && (finite(sub.fiveHourPct) || finite(sub.sevenDayPct))) {
    source = 'kit';
    fiveHour = finite(sub.fiveHourPct) ? sub.fiveHourPct : null;
    sevenDay = finite(sub.sevenDayPct) ? sub.sevenDayPct : null;
    used = [fiveHour, sevenDay].filter(finite);
  }
  const headroomPct = used.length ? Math.max(0, Math.min(100, Math.round(100 - Math.max(...used)))) : null;
  // Out of room means a window is full, not one that rounds to 0% left.
  const exhausted = (used.length > 0 && Math.max(...used) >= 100) || (source !== 't3' && sub?.quotaExhausted === true);

  // T3's own word on the provider wins. Without T3, the kit's sign-in state stands in.
  const signedOut = t3 ? t3.auth === 'unauthenticated' : sub?.state === 'signed_out' || entry.status === 'signed_out';
  const turnedOff = t3?.enabled === false || t3?.status === 'disabled';
  const failing = t3?.status === 'error';
  const healthy = !signedOut && !turnedOff && !failing && !exhausted;

  let note: string | null = null;
  if (signedOut) note = 'Signed out in T3';
  else if (turnedOff) note = 'Turned off in T3';
  else if (failing) note = 'T3 reports an error';
  else if (headroomPct === null) {
    if (t3?.limits?.needsUsageAccess) note = 'T3 needs usage access';
    else if (t3?.limits?.unavailable === 'probeFailed') note = 'T3 could not check usage';
    else if (t3?.limits?.unavailable === 'unsupported') note = 'T3 has no usage for it';
    else if (!t3Paired) note = 'Pair T3 to see room';
    else note = 'No usage reading yet';
  }
  return { headroomPct, fiveHourUsedPct: fiveHour, sevenDayUsedPct: sevenDay, exhausted, healthy, source, note };
}

/** Every subscription this device could run tidying on. The lightest model at low effort is the default. */
export function buildMaintenanceCandidates(inputs: PlanInputs): MaintenanceModelCandidate[] {
  const subs = new Map(inputs.subscriptions.map((s) => [s.providerId, s]));
  const t3 = new Map((inputs.t3 ?? []).map((p) => [p.instanceId, p]));
  const out: MaintenanceModelCandidate[] = [];
  for (const entry of inputs.providers) {
    if (!entry.enabled || !entry.models.length) continue;
    if (!MAINTENANCE_DRIVERS.has(entry.driver) || !inputs.canRun(entry.providerInstanceId, entry.driver)) continue;
    const model = pickModel(entry.models)!;
    const effortOption =
      model.options.find((o) => /effort|reasoning|thinking|thought/i.test(`${o.id} ${o.label}`)) ?? null;
    const values = effortOption?.values ?? [];
    const recommendedEffort =
      values.find((v) => v.value === 'low')?.value ??
      values.find((v) => v.value === 'medium')?.value ??
      effortOption?.defaultValue ??
      null;
    const quota = quotaFor(entry, t3.get(entry.providerInstanceId), inputs.t3 !== null, subs.get(entry.providerInstanceId));
    out.push({
      providerInstanceId: entry.providerInstanceId,
      displayName: entry.displayName,
      shortBadge: entry.shortBadge,
      accentColor: entry.accentColor,
      driver: entry.driver,
      status: quota.healthy ? 'ok' : quota.note === 'Signed out in T3' || entry.status === 'signed_out' ? 'signed_out' : 'limited',
      quota,
      models: entry.models.map((m) => ({ id: m.id, label: m.label })),
      recommendedModel: model.id,
      effortOptionId: effortOption?.id ?? null,
      effortChoices: values.map((v) => ({ value: v.value, label: v.label })),
      recommendedEffort,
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

const MOVE_ON = `If it runs out, ${BRAND.name} moves to the next plan with room.`;
const NONE_SERVES = `The fixed rules still run, and ${BRAND.name} shows a card in Needs You until a plan can.`;

/** Why a plan was picked, in plain words. */
export function pickReason(best: MaintenanceModelCandidate): string {
  if (!best.quota.healthy) {
    return `No plan can tidy right now, so ${best.displayName} is picked for when it can. ${NONE_SERVES}`;
  }
  if (best.quota.headroomPct === null) {
    return `Picked ${best.displayName}: it is signed in and ready, though ${BRAND.name} cannot see its room yet. ${MOVE_ON}`;
  }
  return `Picked ${best.displayName}: it has the most room left (${best.quota.headroomPct}%). ${MOVE_ON}`;
}

/**
 * The plan setup preselects. A working plan already in use is kept. Otherwise the first in rank, even
 * one that cannot serve right now, so a plan is always picked when any exists.
 */
export function chooseSmartDefault(
  candidates: readonly MaintenanceModelCandidate[],
  current?: { provider: string; model: string; effort: string | null } | null
): { smartDefault: MaintenanceModelConfig | null; reason: string } {
  if (current?.provider && current.model) {
    const existing = candidates.find((c) => c.providerInstanceId === current.provider);
    if (existing?.quota.healthy && existing.models.some((m) => m.id === current.model)) {
      return {
        smartDefault: { providerInstanceId: current.provider, model: current.model, effort: current.effort },
        reason: `Keeps ${existing.displayName}, the plan you already use for tidying. ${MOVE_ON}`,
      };
    }
  }
  const best = rankPlans(candidates)[0];
  if (!best) {
    return {
      smartDefault: null,
      reason: `No T3 subscription on this machine can tidy yet. ${NONE_SERVES}`,
    };
  }
  return { smartDefault: candidateChoice(best), reason: pickReason(best) };
}

export interface PlannerDeps {
  getCatalog: () => Promise<ProviderCatalogEntry[]>;
  /** This device's T3 providers with health and quota, or null when T3 is not paired over RPC. */
  t3Limits?: () => Promise<readonly T3ProviderLimits[] | null>;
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

  private async t3(): Promise<readonly T3ProviderLimits[] | null> {
    const now = (this.deps.now ?? Date.now)();
    const ttl = this.deps.t3TtlMs ?? 60_000;
    const profile = this.deps.profile?.() ?? null;
    if (this.t3Cache && this.t3Cache.profile === profile && now - this.t3Cache.at < ttl) return this.t3Cache.value;
    let value: readonly T3ProviderLimits[] | null = null;
    try {
      value = (await this.deps.t3Limits?.()) ?? null;
    } catch {
      value = null;
    }
    // Only an answer is kept, so a T3 paired a moment from now is read on the next call.
    if (value) this.t3Cache = { at: now, profile, value };
    return value;
  }

  /** Every plan, with notes for anything that could not be read. Never throws. */
  async candidates(): Promise<{ candidates: MaintenanceModelCandidate[]; notes: string[] }> {
    const refused = this.deps.profileProblem?.();
    if (refused) return { candidates: [], notes: [refused] };
    const notes: string[] = [];
    let providers: ProviderCatalogEntry[] = [];
    try {
      providers = await this.deps.getCatalog();
    } catch {
      notes.push('Could not read the T3 model list. Scan again to see your subscriptions.');
    }
    let subscriptions: SubscriptionStatus[] = [];
    try {
      subscriptions = this.deps.listSubscriptions();
    } catch {
      // The kit's readings are a fallback. Without them, plans T3 reports no usage for show no room.
    }
    const t3 = await this.t3();
    const canRun = (id: string, driver: string) => {
      try {
        return this.deps.canRun(id, driver);
      } catch {
        return false;
      }
    };
    return { candidates: buildMaintenanceCandidates({ providers, t3, subscriptions, canRun }), notes };
  }
}
