import { planCheckId } from '@dusk/shared/sorting';
import { z } from 'zod';
import type { Store } from '../db.js';
import type { HealthCheck, SubscriptionStatus } from '../types.js';
import type { Provider } from './types.js';

/*
 * Which plans are signed out, by what T3 says of them over the link. On a computer without the operator's
 * kit nothing else tells. T3 lists every plan it knows, also those nobody ever used, so only one that was
 * signed in while this inbox looked counts.
 */

/** A machine, and its plans as its T3 last listed them. */
export interface MachinePlans {
  environmentId: string;
  name: string;
  enabled: boolean;
  /** Whether it is connected now, so that its T3 would have told of a change. */
  connected: boolean;
  /** Empty until its T3 has sent the list. */
  providers: readonly Provider[];
  /** When it did last. */
  toldAt: number;
}

export interface PlanReport {
  /** One check for each plan that is signed out. */
  signedOut: HealthCheck[];
  /**
   * Whether a reading of this computer that calls a plan signed out counts no more: the plan is turned off in T3,
   * or T3 called it signed in after the reading had not been renewed for an hour.
   */
  overrules: (reading: SubscriptionStatus) => boolean;
}

/** What T3 calls a plan that got no name of its own. */
const DRIVERS: Readonly<Record<string, string>> = {
  claudeAgent: 'Claude', codex: 'Codex', gemini: 'Gemini', antigravity: 'Antigravity', cursor: 'Cursor', opencode: 'OpenCode', grok: 'Grok',
};

/** A plan must be signed out for this long before that is an alert. A person who signs in anew, or a T3 that starts, is done sooner. */
const SIGNED_OUT_MS = 60_000;
/** A reading of the operator's kit goes before T3's word for this long. */
const READING_MS = 60 * 60_000;

const KEY = 'plans_in_t3_v1';
/** What T3 last said of a plan, by `machine/plan`. It outlives a restart. One that is signed out and never was signed in is not in here. */
const known = z.record(z.object({
  name: z.string(),
  state: z.enum(['in', 'out', 'off']),
  since: z.string().datetime(),
  /** It was still signed out after that time, so its alert stands until T3 says otherwise. */
  alert: z.literal(true).optional(),
  /** The kit's readings up to this moment are overruled. */
  readingsTo: z.number().optional(),
}));
type Known = z.infer<typeof known>;

/** How a plan stands. Null while T3 does not know, which changes nothing. */
function standing({ enabled, installed, status, auth }: Provider): 'in' | 'out' | 'off' | null {
  // Before T3 has looked, it calls every program missing and gives a warning. An error is its finding.
  if (!enabled || status === 'disabled' || (installed === false && status === 'error')) return 'off';
  return auth?.status === 'authenticated' ? 'in' : auth?.status === 'unauthenticated' ? 'out' : null;
}

const called = (plan: Provider) => plan.displayName?.trim() || DRIVERS[plan.driver] || plan.instanceId;
/** The name of a plan. Two of the same name on one machine are told apart by their ID in T3. */
const nameOf = (plan: Provider, all: readonly Provider[]) =>
  (all.filter((other) => called(other) === called(plan)).length > 1 ? `${called(plan)} (${plan.instanceId})` : called(plan));

export class PlanChecks {
  constructor(private readonly store: Pick<Store, 'getMeta' | 'setMeta'>, private readonly config: { t3EnvironmentId: string }) {}

  /** `subscriptions` are the readings of the operator's kit, which speak for the plans of this computer. */
  read(machines: readonly MachinePlans[], subscriptions: readonly SubscriptionStatus[], now = Date.now()): PlanReport {
    const stored = this.store.getMeta(KEY);
    const before = this.parse(stored);
    const after: Known = {};
    const isHere = ({ environmentId }: MachinePlans) => environmentId === this.config.t3EnvironmentId;
    const readingsOf = (plan: string) => subscriptions.filter((sub) => sub.providerId === plan);
    const isFresh = (sub: SubscriptionStatus) => now - Date.parse(sub.updatedAt) < READING_MS;
    for (const machine of machines) {
      const { environmentId, enabled, connected, providers } = machine;
      const own = `${environmentId}/`;
      if (!enabled || !providers.length) {
        for (const [key, plan] of Object.entries(before)) if (key.startsWith(own)) after[key] = plan;
        continue;
      }
      const used = providers.filter((plan) => standing(plan) !== 'off');
      for (const plan of providers) {
        const key = own + plan.instanceId;
        const was = before[key];
        const says = standing(plan);
        const state = says ?? was?.state;
        // Nobody ever signed in to it, or nobody did since it was turned on again.
        if (!state || (state === 'out' && (!was || was.state === 'off'))) continue;
        const since = was?.state === state ? was.since : new Date(now).toISOString();
        const stillOut = connected && says === 'out' && now - Date.parse(since) >= SIGNED_OUT_MS;
        const old = isHere(machine) && connected && says === 'in'
          ? readingsOf(plan.instanceId).filter((sub) => sub.state === 'signed_out' && !isFresh(sub)) : [];
        const readingsTo = Math.max(was?.readingsTo ?? 0, ...old.map((sub) => Date.parse(sub.updatedAt) || 0));
        after[key] = {
          name: nameOf(plan, used), state, since,
          ...(state === 'out' && (was?.alert || stillOut) ? { alert: true as const } : {}), ...(readingsTo > 0 ? { readingsTo } : {}),
        };
      }
    }
    const next = JSON.stringify(after);
    if (next !== (stored ?? '{}')) this.store.setMeta(KEY, next);

    const overrules = (sub: SubscriptionStatus) => {
      const plan = after[`${this.config.t3EnvironmentId}/${sub.providerId}`];
      return sub.state === 'signed_out' && plan !== undefined && (plan.state === 'off' || Date.parse(sub.updatedAt) <= (plan.readingsTo ?? 0));
    };
    /** Whether the kit's own readings decide about a plan of this computer. */
    const kitSays = (plan: string) => readingsOf(plan)
      .some((sub) => !overrules(sub) && (sub.state === 'signed_out' || (sub.state !== 'unknown' && isFresh(sub))));
    const on = machines.filter((machine) => machine.enabled);
    const signedOut = on.flatMap((machine) => Object.entries(after).flatMap(([key, { name, since, alert }]): HealthCheck[] => {
      const own = `${machine.environmentId}/`;
      const plan = key.slice(own.length);
      if (!alert || !key.startsWith(own) || (isHere(machine) && kitSays(plan))) return [];
      return [{
        id: planCheckId(machine.environmentId, plan), category: 't3', name: on.length > 1 || !isHere(machine) ? `${name} on ${machine.name}` : name, state: 'broken',
        summary: 'Signed out in T3.', detail: null, repairHint: 'Sign in to it in T3, under Settings, Providers.',
        lastCheckedAt: machine.toldAt > 0 ? new Date(machine.toldAt).toISOString() : since, lastSuccessAt: since,
      }];
    }));
    return { signedOut, overrules };
  }

  private parse(stored: string | null | undefined): Known {
    try { return known.parse(JSON.parse(stored ?? '{}')); } catch { return {}; }
  }
}
