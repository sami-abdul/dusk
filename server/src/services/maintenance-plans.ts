import { isDeepStrictEqual } from 'node:util';
import { canStandIn } from '@dusk/shared/types';
import type {
  AutomationSettingsState, LeftOutPlan, MaintenanceModelCandidate, MaintenanceModelConfig, PlanProblem, T3Plan, T3Plans, TidyingFault,
  TidyingModel, TidyingPlans,
} from '@dusk/shared/types';
import { modelWindows, planWindows, unread, type T3ProviderLimits, type T3UsageWindow } from '../t3-host/provider-limits.js';
import type { SubscriptionStatus } from '../types.js';
import { formatOptionValueLabel, OTHER_AGENT, T3_OWN_PLANS, TURNED_OFF, UNCLEAR, type ProviderCatalogEntry } from './provider-catalog.js';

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
export const MAINTENANCE_DRIVERS = new Set(['claudeAgent', 'claude', 'codex', 'antigravity']);
/** Agents that T3 never asks for their usage, so no number is on its way. One may still send its own. */
const USAGE_NOT_ASKED = new Set(['acpRegistry']);
/** Below this much room a plan still serves, but ranks after plans with more. */
export const LOW_ROOM_PCT = 25;

/** What tidying starts with on a plan, on medium effort, and the family that has another version of it. */
const OPUS = { id: 'claude-opus-5-6', family: /opus/i };
const FIRST_MODEL: Partial<Record<string, typeof OPUS>> = {
  claudeAgent: OPUS, claude: OPUS, codex: { id: 'gpt-6.3-astra', family: /astra/i }, antigravity: { id: 'gemini-4-neon', family: /neon/i },
};

/** Why a plan is left out that `problem` has nothing against. */
const NOT_SET_UP: PlanProblem = { reason: 'T3 cannot find its program on this computer.', advice: 'Install it in T3, under Settings, Providers.' };
const NO_MODEL: PlanProblem = { reason: 'T3 shows no model for it.', advice: 'Sign in to it there, or show one of its models.' };

export interface PlanInputs {
  providers: readonly ProviderCatalogEntry[];
  /** This device's T3 providers, or null when T3 gave no answer. */
  t3: readonly T3ProviderLimits[] | null;
  /** Whether this device's T3 is connected here, even when it is offline now. Without it, an answer says so. */
  connected?: boolean;
  /** The kit's readings, the fallback for quota. */
  subscriptions: readonly SubscriptionStatus[];
  /** Why tidying cannot start a plan's program on this computer, or null when it can. */
  problem: (providerInstanceId: string) => PlanProblem | null;
  /** The plan tidying runs on, which stays on the list while it is off in T3, with the model picked. */
  inUse?: MaintenanceModelConfig | null;
  now?: number;
}

/** The version in a model's name, such as 5-6 in `claude-opus-5-6`, and the name without it. A date in it is no version. */
function versionOf(id: string): { version: string; name: string } {
  const undated = id.replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2})(?!\d)/, '');
  const version = /-\d+(?:[.-]\d+)*/.exec(undated)?.[0] ?? '';
  return { version: version.slice(1), name: undated.replace(version, '') };
}

/**
 * The models of a plan in the order tidying would take them: the one named above, the newest of its
 * family, or else the plan's own default. The others follow as T3 lists them, from there down, since it
 * lists a smaller model after a larger one.
 */
function inOrder(models: ProviderCatalogEntry['models'], driver: string): ProviderCatalogEntry['models'] {
  const first = FIRST_MODEL[driver];
  // The shortest name is the family itself. The longer ones are kinds of it, such as a mini, and come after it.
  // A name without a version, such as one the person added, comes last.
  const family = models.filter((m) => first?.family.test(m.id)).sort((a, b) => {
    const [one, other] = [versionOf(a.id), versionOf(b.id)];
    return Number(b.id === first!.id) - Number(a.id === first!.id) || Number(!one.version) - Number(!other.version) ||
      one.name.length - other.name.length || other.version.localeCompare(one.version, 'en', { numeric: true });
  });
  const start = family[0] ?? models.find((m) => m.isDefault) ?? models[0];
  const at = models.indexOf(start);
  return [...new Set([start, ...family, ...models.slice(at), ...models])];
}

const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/** A budget or a limit on some models says nothing about the price of the whole plan. */
function price(plan: T3ProviderLimits | undefined, sub: SubscriptionStatus | undefined) {
  if (plan && unread(plan)) return { unread: true as const };
  if (plan && (plan.auth !== 'authenticated' || plan.fixedPrice === null)) return {};
  const fixedPrice = plan?.fixedPrice ?? (
    plan?.limits?.windows.some((w) => !w.someModels && (w.kind === 'session' || w.kind === 'weekly')) ||
    finite(sub?.fiveHourPct) || finite(sub?.sevenDayPct)
  );
  // T3 may be offline or may have omitted a plan from its answer. Neither says how it bills.
  return plan || fixedPrice ? { fixedPrice } : {};
}

/** Off in T3, by its settings or by its own word. */
const isOff = (entry: Pick<ProviderCatalogEntry, 'enabled'>, t3: T3ProviderLimits | undefined) =>
  !entry.enabled || t3?.enabled === false || t3?.status === 'disabled';

/** What is known of a plan: T3's files, T3's own word on it, whether T3 is connected here, and the kit's reading. */
type PlanFacts = [
  entry: Pick<ProviderCatalogEntry, 'driver' | 'enabled' | 'status'>, t3: T3ProviderLimits | undefined, t3Connected: boolean, sub: SubscriptionStatus | undefined,
];

/** `windows` are those of T3's that count here. */
function quotaFor(windows: readonly T3UsageWindow[], ...[entry, t3, t3Connected, sub]: PlanFacts): MaintenanceModelCandidate['quota'] {
  let source: 't3' | 'kit' | null = null;
  let used: number[] = [];
  let fiveHour: number | null = null;
  let sevenDay: number | null = null;
  let full: (string | null)[] = [];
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
  const turnedOff = isOff(entry, t3);
  const failing = t3?.status === 'error' || t3?.installed === false;
  const healthy = !signedOut && !turnedOff && !failing && !exhausted;

  let note: string | null = null;
  // First, because T3 looks at the sign-in only once the plan is on.
  if (turnedOff) note = 'Turned off in T3';
  else if (signedOut) note = 'Signed out in T3';
  else if (t3?.installed === false) note = 'T3 cannot find its program';
  else if (failing) note = 'T3 reports an error';
  // Out of room says more than a reading that is missing.
  else if (headroomPct === null && !exhausted) {
    if (t3?.limits?.needsUsageAccess) note = 'T3 needs usage access';
    else if (t3?.limits?.unavailable === 'probeFailed') note = 'T3 could not check usage';
    else if (t3?.limits?.unavailable === 'unsupported' || (t3 && !t3.limits && USAGE_NOT_ASKED.has(entry.driver))) note = 'T3 does not say how much is left.';
    else if (!t3Connected) note = 'Connect T3 to see room';
    else note = 'No usage reading yet';
  }
  return { headroomPct, fiveHourUsedPct: fiveHour, sevenDayUsedPct: sevenDay, exhausted, healthy, source, note, resetsAt };
}

/** The room of a plan as a whole. `someLess` says that some of its models have less. */
function planQuota(now: number, ...facts: PlanFacts): MaintenanceModelCandidate['quota'] {
  const { windows, someLess } = facts[1] ? planWindows(facts[1], now) : { windows: [], someLess: false };
  return { ...quotaFor(windows, ...facts), someLess };
}

/** The room of one model of a plan, which may have a week of its own. */
function modelQuota(model: string, now: number, ...facts: PlanFacts): MaintenanceModelCandidate['quota'] {
  const { windows, oneModel } = facts[1] ? modelWindows(facts[1], model, now) : { windows: [], oneModel: false };
  return { ...quotaFor(windows, ...facts), ...(oneModel ? { oneModel } : {}) };
}

/**
 * Every plan that is on in T3 and whose program is on this computer, in T3's order, with the room it
 * has. Unlike the tidying plans it holds the ones tidying cannot run on, such as Cursor.
 */
export function buildT3Plans(inputs: Pick<PlanInputs, 'providers' | 't3' | 'connected' | 'subscriptions' | 'now'>): T3Plan[] {
  const subs = new Map(inputs.subscriptions.map((s) => [s.providerId, s]));
  const t3 = new Map((inputs.t3 ?? []).map((p) => [p.instanceId, p]));
  const now = inputs.now ?? Date.now();
  return inputs.providers.filter((entry) => !entry.unused && !isOff(entry, t3.get(entry.providerInstanceId))).map((entry) => {
    const { providerInstanceId, displayName, shortBadge, accentColor, driver } = entry;
    const quota = planQuota(now, entry, t3.get(providerInstanceId), inputs.connected ?? inputs.t3 !== null, subs.get(providerInstanceId));
    return { providerInstanceId, displayName, shortBadge, accentColor, driver, quota };
  });
}

interface FaultInputs extends Pick<PlanInputs, 't3' | 'subscriptions' | 'problem' | 'now'> {
  settings: Pick<AutomationSettingsState, 'enabled' | 'intervalMinutes' | 'provider' | 'model' | 'tasks'>;
}

/**
 * The plan picked for tidying while T3 says that it cannot run with the model picked, and whether
 * another one can. Null while it can, while nothing runs on a schedule, and while T3 is not there to say.
 */
export function tidyingFault({ settings, t3, subscriptions, problem, now = Date.now() }: FaultInputs): TidyingFault | null {
  const { enabled, intervalMinutes, provider, model, tasks } = settings;
  if (!t3?.length || !enabled || !intervalMinutes || !provider || !model || !tasks.some((task) => task.enabled)) return null;
  const picked = t3.find((plan) => plan.instanceId === provider);
  const quota = picked && modelQuota(model, now, ...factsFor(picked, subscriptions));
  if (quota?.healthy) return null;
  return {
    plan: picked && quota
      ? { providerInstanceId: provider, displayName: picked.displayName ?? provider, driver: picked.driver, quota } : null,
    covered: hasAlternative(provider, t3, subscriptions, now, problem),
  };
}

function factsFor(plan: T3ProviderLimits, subscriptions: readonly SubscriptionStatus[]): PlanFacts {
  return [{ driver: plan.driver, enabled: true, status: 'unknown' }, plan, true, subscriptions.find((s) => s.providerId === plan.instanceId)];
}

/** Health and the maintenance agent must agree on whether tidying can move. */
function hasAlternative(provider: string, t3: readonly T3ProviderLimits[], subscriptions: readonly SubscriptionStatus[], now: number, problem: PlanInputs['problem']) {
  return t3.some((plan) => {
    if (plan.instanceId === provider || !MAINTENANCE_DRIVERS.has(plan.driver)) return false;
    const facts = factsFor(plan, subscriptions);
    const billing = price(plan, facts[3]);
    const ready = (quota: MaintenanceModelCandidate['quota']) => canStandIn({ ...billing, quota });
    // T3 may name no models. Then all there is to go by is the plan as a whole.
    const available = plan.models ? plan.models.some((m) => ready(modelQuota(m.id, now, ...facts))) : ready(planQuota(now, ...facts));
    return available && !problem(plan.instanceId);
  });
}

const effortOption = (model: ProviderCatalogEntry['models'][number]) =>
  model.options.find((o) => /effort|reasoning|thinking|thought/i.test(`${o.id} ${o.label}`)) ?? null;

/** A level as T3 takes it with a new thread. Without one that the model has, T3 picks. */
export function effortChoice(model: ProviderCatalogEntry['models'][number], effort: string | null): { options?: Record<string, string> } {
  const option = effortOption(model);
  return option && effort && option.values.some(({ value }) => value === effort) ? { options: { [option.id]: effort } } : {};
}

/** Levels of T3's own that no program takes: a word for the prompt, and a run with many agents. */
const NO_LEVEL = new Set(['ultrathink', 'ultracode']);

/** A model with the thinking levels it takes. Medium is the default, or else the model's own. */
function tidyingModel(model: ProviderCatalogEntry['models'][number]): TidyingModel {
  const option = effortOption(model);
  const values = (option?.values ?? []).filter((v) => !NO_LEVEL.has(v.value));
  return {
    id: model.id,
    label: model.label,
    efforts: values.map((v) => ({ value: v.value, label: v.label })),
    recommendedEffort:
      (values.find((v) => v.value === 'medium') ?? values.find((v) => v.value === option?.defaultValue) ?? values[0])?.value ?? null,
  };
}

/**
 * T3 names no models for a plan that is off or signed out, so those on its card are a guess. The model
 * and level tidying runs on are not gone because of that, and the card keeps them. A guessed model that
 * only lacks the level keeps its name and its other levels.
 */
function keepPicked(models: TidyingModel[], driver: string, { model, effort }: MaintenanceModelConfig): TidyingModel[] {
  const level = effort === null ? [] : [{ value: effort, label: formatOptionValueLabel(driver, effort) }];
  const known = models.find((m) => m.id === model);
  if (!known) return [...models, { id: model, label: model, efforts: level, recommendedEffort: effort }];
  if (effort === null || known.efforts.some((e) => e.value === effort)) return models;
  return models.map((m) => (m === known ? { ...m, efforts: [...m.efforts, ...level], recommendedEffort: m.recommendedEffort ?? effort } : m));
}

/**
 * Every plan this device could run tidying on, and the others with the reason. One that is off in T3 is
 * left out, as T3's own lists do, unless tidying runs on it: then it is there with that reason. Its room is
 * that of the model tidying would run, and a plan whose first model has none starts with the next one that
 * has some. Without a plan to run on, the ones that only have to be turned on or set up are named too.
 */
export function buildMaintenanceCandidates(inputs: PlanInputs): Required<Pick<TidyingPlans, 'candidates' | 'leftOut'>> {
  const subs = new Map(inputs.subscriptions.map((s) => [s.providerId, s]));
  const t3 = new Map((inputs.t3 ?? []).map((p) => [p.instanceId, p]));
  const now = inputs.now ?? Date.now();
  const candidates: MaintenanceModelCandidate[] = [];
  const leftOut: LeftOutPlan[] = [];
  const idle: LeftOutPlan[] = [];
  for (const entry of inputs.providers) {
    const { providerInstanceId: id, displayName, shortBadge, accentColor, driver } = entry;
    const about = { providerInstanceId: id, displayName, shortBadge, accentColor, driver };
    const runs = MAINTENANCE_DRIVERS.has(driver);
    const said = t3.get(id);
    const picked = inputs.inUse?.providerInstanceId === id ? inputs.inUse : null;
    const off = isOff(entry, said);
    if (entry.unused || (off && !picked)) {
      if (runs) (picked ? leftOut : idle).push({ ...about, ...(entry.unused ? NOT_SET_UP : TURNED_OFF) });
      continue;
    }
    const kept = picked && said && !said.models?.length ? picked : null;
    // With no model to guess either, such as when the person hid them all, the card has the picked one.
    const named: ProviderCatalogEntry['models'] = entry.models.length || !kept ? entry.models : [{ id: kept.model, label: kept.model, options: [] }];
    // Nothing starts on a plan that is off, so whether its program runs here is not asked.
    const problem = !runs ? OTHER_AGENT : (off ? null : inputs.problem(id)) ?? (named.length ? null : off ? TURNED_OFF : NO_MODEL);
    if (problem) {
      leftOut.push({ ...about, ...problem });
      continue;
    }
    const quotaOf = (model: string) => modelQuota(model, now, entry, said, inputs.connected ?? inputs.t3 !== null, subs.get(id));
    const order = inOrder(named, driver);
    const first = order.find((m) => !quotaOf(m.id).exhausted) ?? order[0];
    const model = tidyingModel(first);
    const models = kept ? keepPicked(named.map(tidyingModel), driver, kept) : named.map(tidyingModel);
    const quota = quotaOf(models.find((m) => m.id === picked?.model)?.id ?? model.id);
    candidates.push({
      ...about,
      ...price(said, subs.get(id)),
      status: quota.healthy ? 'ok' : quota.note === 'Signed out in T3' ? 'signed_out' : 'limited',
      quota,
      models: models.map((m) => {
        const own = quotaOf(m.id);
        return isDeepStrictEqual(own, quota) ? m : { ...m, quota: own };
      }),
      recommendedModel: model.id,
      recommendedEffort: model.recommendedEffort,
      effortOptionId: effortOption(first)?.id ?? null,
      effortChoices: model.efforts,
    });
  }
  return { candidates, leftOut: candidates.length ? leftOut : [...leftOut, ...idle] };
}

function tier(c: MaintenanceModelCandidate): number {
  if (!c.quota.healthy) return 4;
  if (!canStandIn(c)) return 3;
  if (c.quota.headroomPct === null) return 1;
  return c.quota.headroomPct >= LOW_ROOM_PCT ? 0 : 2;
}

/**
 * Fixed-price plans first, by room left, then unknown room, then low room. Plans that need a
 * manual pick follow, then those that cannot serve. T3's order breaks ties.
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
  /** The same as T3 sent it last by itself. While T3 is connected it sends its list again with each change. */
  t3Sent?: () => readonly T3ProviderLimits[] | null;
  /** Whether this device's T3 is connected here, so nothing asks to connect one that is only offline. */
  t3Connected?: () => boolean;
  /** Whether T3's settings file is there and cannot be read, which keeps every plan from running. */
  settingsUnread?: () => boolean;
  listSubscriptions: () => SubscriptionStatus[];
  problem: PlanInputs['problem'];
  /** Asks the programs of these plans what only they can say, before `problem` is asked. `fresh` as in `getCatalog`. */
  look?: (providerInstanceIds: string[], fresh: boolean) => Promise<void>;
  /**
   * Why no plan may run, such as the T3 data folder now being another profile than this inbox's, or
   * null when plans may run. While it names a reason the planner offers no plan.
   */
  profileProblem?: () => string | null;
  /** Whether there is no T3 on this computer. Every plan is one of its, so then there is none to list or to ask about. */
  withoutT3?: () => boolean;
  now?: () => number;
  /** The T3 profile the folder on disk names now. T3's answer is reused only for the same profile. */
  profile?: () => string;
  /** How long T3's answer is reused. `server.getConfig` is large, so it is read at most once a minute. */
  t3TtlMs?: number;
}

/** A stale window still tells us how the plan is billed, but no longer how much room it has. */
function stillTrue(answer: readonly T3ProviderLimits[], now: number): T3ProviderLimits[] {
  return answer.map((p) => (p.limits
    ? { ...p, ...(price(p, undefined).fixedPrice && { fixedPrice: true }),
        limits: { ...p.limits, windows: p.limits.windows.filter((w) => Date.parse(w.resetsAt ?? '') > now) } }
    : p));
}

export class MaintenancePlanner {
  private t3Cache: { at: number; profile: string | null; value: readonly T3ProviderLimits[] } | null = null;
  /** The list T3 had sent when it last answered a question. The answer is newer, until T3 sends another list. */
  private sentBefore: readonly T3ProviderLimits[] | null = null;
  /** The last answer of `fault`, what it went by, and when the next used-up limit resets. */
  private judged: { by: readonly unknown[]; until: number; fault: TidyingFault | null } = { by: [], until: 0, fault: null };
  /** The plans of T3's settings that its answer did not name when it was last asked about them. */
  private askedAbout = '';
  /** The read for `rooms` that is under way, which another list opened meanwhile waits for too. */
  private roomsRead: ReturnType<MaintenancePlanner['t3']> | null = null;

  constructor(private readonly deps: PlannerDeps) {}

  /**
   * The plan picked for tidying while it cannot run, by the list T3 sent last. Every state for a page asks
   * for it and it reads T3's files, so it is worked out again only once T3, the kit or the person changed
   * something, once a limit that was used up has reset, or after a minute, since the files may have changed.
   * `changes` counts what the person changed.
   * While tidying is paused, because another T3 profile is on disk, no plan is at fault.
   */
  fault(automation: { settings: FaultInputs['settings']; changes: number }, subscriptions: readonly SubscriptionStatus[]): TidyingFault | null {
    const t3 = this.deps.t3Sent?.();
    if (!t3?.length || this.deps.profileProblem?.()) return null;
    const by = [t3, automation.changes, JSON.stringify(subscriptions), this.deps.profile?.()];
    const now = (this.deps.now ?? Date.now)();
    if (now >= this.judged.until || by.some((one, i) => one !== this.judged.by[i])) {
      const resets = t3.flatMap((plan) => plan.limits?.windows ?? []).filter((w) => w.usedPercent >= 100).map((w) => Date.parse(w.resetsAt ?? ''));
      this.judged = {
        by, until: Math.min(now + 60_000, ...resets.filter((at) => at > now)),
        fault: tidyingFault({ settings: automation.settings, t3, subscriptions, now, problem: (id) => this.problem(id) }),
      };
      // Only its program can say some of what speaks against another plan. Such an answer counts from the next time on.
      if (this.judged.fault?.covered) {
        const on = t3.filter((plan) => !isOff({ enabled: true }, plan)).map((plan) => plan.instanceId);
        void this.deps.look?.(on, false).catch(() => {});
      }
    }
    return this.judged.fault;
  }

  /**
   * This device's T3 as it answers now, or did within the last minute. While it does not, `answer` is
   * null and `last` is what it said last for this T3 profile, however long ago that was. `reused` says
   * that the answer is one from before this call.
   */
  private async t3(fresh: boolean): Promise<{ answer: readonly T3ProviderLimits[] | null; last: readonly T3ProviderLimits[] | null; reused?: true }> {
    const now = (this.deps.now ?? Date.now)();
    const profile = this.deps.profile?.() ?? null;
    const sent = this.deps.t3Sent?.() ?? null;
    const kept = this.t3Cache?.profile === profile ? this.t3Cache : null;
    if (sent?.length && !fresh) {
      const value = kept && sent === this.sentBefore ? kept.value : sent;
      this.t3Cache = { at: now, profile, value };
      return { answer: value, last: null, reused: true };
    }
    const recent = kept !== null && now - kept.at < (this.deps.t3TtlMs ?? 60_000);
    if (kept && recent && !fresh) return { answer: kept.value, last: null, reused: true };
    let value: readonly T3ProviderLimits[] | null = null;
    try {
      value = (await this.deps.t3Limits?.()) ?? null;
    } catch {
      value = null;
    }
    // Only an answer is kept, so a T3 paired a moment from now is read on the next call. T3 always names
    // the drivers it knows, so an empty list is none.
    if (value?.length) {
      this.t3Cache = { at: now, profile, value };
      this.sentBefore = sent;
      return { answer: value, last: null };
    }
    return { answer: null, last: kept && (recent ? kept.value : stillTrue(kept.value, now)) };
  }

  private async catalog(fresh: boolean, t3: readonly T3ProviderLimits[] | null): Promise<PlanCatalog> {
    try {
      return await this.deps.getCatalog(fresh, t3);
    } catch {
      // The same as no answer: the notes say so.
      return { providers: [], live: false };
    }
  }

  /** T3's answer, or what it said last, with the plans that this and its files name. */
  private async read(fresh: boolean) {
    const { answer, last, reused } = await this.t3(fresh);
    const connected = this.deps.t3Connected?.();
    // What a T3 that is silent now said last names more plans than its files do. One that is no longer
    // connected may still answer another way, so there its last word comes second.
    let t3 = answer ?? (connected === false ? null : last);
    let catalog = await this.catalog(fresh, t3);
    if (!t3 && last && !catalog.live) {
      t3 = last;
      catalog = await this.catalog(false, t3);
    }
    const named = new Set(answer?.map((p) => p.instanceId));
    const unnamed = answer ? catalog.providers.map((p) => p.providerInstanceId).filter((id) => !named.has(id)).join(' ') : '';
    return { answer, connected, t3, catalog, unnamed, reused };
  }

  /**
   * Whether T3 may have this plan although a list it did not send itself does not name it: one that T3
   * has without any settings is only in its own answer.
   */
  mayHave(providerInstanceId: string): boolean {
    return T3_OWN_PLANS.has(providerInstanceId);
  }

  /** Recheck a move before each send, without asking T3 again. A fresh read supersedes older notifications. */
  stillCanStandIn(provider: string, model: string): boolean {
    const sent = this.deps.t3Sent?.();
    const now = (this.deps.now ?? Date.now)();
    const profile = this.deps.profile?.() ?? null;
    if (sent?.length && sent !== this.sentBefore) this.t3Cache = { at: now, profile, value: sent };
    // Without another reading, the decision made at the start of this run stands.
    if (!this.t3Cache || this.t3Cache.profile !== profile) return true;
    const plan = this.t3Cache.value.find((p) => p.instanceId === provider);
    if (!plan || (plan.models?.length && !plan.models.some((m) => m.id === model))) return false;
    const facts = factsFor(plan, this.subscriptions());
    const quota = modelQuota(model, now, ...facts);
    // A pending sign-in check alone cannot undo a move that already passed the price check.
    if (unread(plan) || plan.auth === 'unknown') return quota.healthy && plan.fixedPrice !== false && plan.fixedPrice !== null;
    return canStandIn({ ...price(plan, facts[3]), quota });
  }

  /** Whether another plan in T3 can stand in for `provider` right now. */
  hasFallback(provider: string, subscriptions: readonly SubscriptionStatus[]): boolean {
    const t3 = this.deps.t3Sent?.();
    if (!t3?.length || this.deps.profileProblem?.()) return false;
    const now = (this.deps.now ?? Date.now)();
    return hasAlternative(provider, t3, subscriptions, now, (id) => this.problem(id));
  }

  /** Why tidying cannot start a plan's program on this computer, or null when it can. */
  problem(providerInstanceId: string): PlanProblem | null {
    try {
      return this.deps.problem(providerInstanceId);
    } catch {
      return UNCLEAR;
    }
  }

  private subscriptions(): SubscriptionStatus[] {
    try {
      return this.deps.listSubscriptions();
    } catch {
      // The kit is optional. T3 can still report the price and room.
      return [];
    }
  }

  /** The same with the kit's readings. `live` says whether T3 named the plans itself just now. */
  private async known(fresh: boolean) {
    let read = await this.read(fresh);
    // A plan in T3's settings that its answer from before does not name was added since. T3 is asked
    // about it right away, but not again and again about one it never names, nor when it just answered.
    if (read.reused && read.unnamed && read.unnamed !== this.askedAbout) read = await this.read(true);
    if (read.answer) this.askedAbout = read.unnamed;
    const { answer, connected, t3, catalog } = read;
    return { catalog, t3, connected, subscriptions: this.subscriptions(), live: catalog.live && t3 === answer };
  }

  /** Every plan the T3 on this computer has on, with the room left, for Health. Never throws. */
  async plans(options: { fresh?: boolean } = {}): Promise<T3Plans> {
    if (this.deps.profileProblem?.() || this.deps.withoutT3?.()) return { plans: [], live: false };
    const { catalog, t3, connected, subscriptions, live } = await this.known(options.fresh === true);
    return { plans: buildT3Plans({ providers: catalog.providers, t3, connected, subscriptions, now: (this.deps.now ?? Date.now)() }), live };
  }

  /**
   * Every plan tidying can use, and the others with the reason. `live` says whether T3 named them itself
   * just now. When it did not, `notes` says why they may be out of date, or why there are none.
   * `options.fresh` asks T3 again instead of reusing an answer up to a minute old, as after signing in to a
   * plan there. `options.inUse` is the plan tidying runs on, read after the last wait. Never throws.
   */
  async candidates(
    options: { fresh?: boolean; inUse?: () => MaintenanceModelConfig | null } = {}
  ): Promise<ReturnType<typeof buildMaintenanceCandidates> & { notes: string[]; live: boolean; noT3?: true }> {
    const refused = this.deps.profileProblem?.();
    if (refused) return { candidates: [], leftOut: [], notes: [refused], live: false };
    if (this.deps.withoutT3?.()) return { candidates: [], leftOut: [], notes: [], live: false, noT3: true };
    const { catalog, t3, connected, subscriptions, live } = await this.known(options.fresh === true);
    // Nothing starts on a plan that is off, or whose program T3 did not find.
    const on = catalog.providers.filter((entry) => !entry.unused && !isOff(entry, t3?.find((p) => p.instanceId === entry.providerInstanceId)));
    await this.deps.look?.(on.map((entry) => entry.providerInstanceId), options.fresh === true).catch(() => {});
    const inUse = options.inUse?.() ?? null;
    const { candidates, leftOut: rows } = buildMaintenanceCandidates({
      providers: catalog.providers, t3, connected, subscriptions, problem: (id) => this.problem(id), inUse, now: (this.deps.now ?? Date.now)(),
    });
    // While T3 is silent, what it said before is no reason to leave the plan in use. What keeps its program from starting here is.
    const leftOut = live ? rows : rows.filter(({ providerInstanceId: id }) => id !== inUse?.providerInstanceId || this.problem(id));
    const notes: string[] = [];
    if (!candidates.length && this.deps.settingsUnread?.()) notes.push(T3_SETTINGS_UNREAD);
    else if (!live) notes.push((connected === false ? T3_NOT_CONNECTED : T3_NO_ANSWER)[candidates.length || leftOut.length ? 'some' : 'none']);
    return { candidates, leftOut, notes, live };
  }

  /**
   * The room in every plan T3 names, by the plan's ID, those tidying cannot run on too. It is for a
   * list that has no place to say that a number may be old. So only what T3 answers now or did within
   * the last minute counts, not what it said before, nor the kit's readings. Without it there is none.
   */
  async rooms(): Promise<Record<string, MaintenanceModelCandidate['quota']>> {
    if (this.deps.profileProblem?.()) return {};
    this.roomsRead ??= this.t3(false).finally(() => { this.roomsRead = null; });
    const { answer } = await this.roomsRead;
    return roomsIn(answer ?? [], (this.deps.now ?? Date.now)());
  }
}

/** The room in each of these plans at `now`, by the plan's ID. */
export function roomsIn(t3: readonly T3ProviderLimits[], now: number): Record<string, MaintenanceModelCandidate['quota']> {
  return Object.fromEntries(t3.map((said) =>
    [said.instanceId, planQuota(now, { driver: said.driver, enabled: true, status: 'unknown' }, said, true, undefined)]));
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
  const { candidates, leftOut, notes, noT3 } = await planner.candidates({ ...options, inUse: read.inUse });
  return { candidates: rankPlans(candidates), leftOut, inUse: read.inUse(), profile, notes, ...(noT3 && { noT3 }) };
}
