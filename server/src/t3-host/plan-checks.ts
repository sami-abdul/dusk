import { planCheckId, planMachine } from '@dusk/shared/sorting';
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
   * Whether a reading of this computer that calls a plan signed out counts no more: the plan is turned off in T3 or
   * gone from it, somebody signed in to it since, or T3 calls it signed in and nothing has read it for an hour.
   */
  overrules: (reading: SubscriptionStatus) => boolean;
  /** Whether T3 names the plan that a word like "some plan here is signed out" is about, when that was said at this time. */
  names: (saidAt: string) => boolean;
}

/** What T3 calls a plan that got no name of its own. */
const DRIVERS: Readonly<Record<string, string>> = {
  claudeAgent: 'Claude', codex: 'Codex', gemini: 'Gemini', antigravity: 'Antigravity', cursor: 'Cursor', opencode: 'OpenCode', grok: 'Grok',
};

/** A plan must be signed out for this long before that is an alert. A person who signs in anew, or a T3 that starts, is done sooner. */
const SIGNED_OUT_MS = 60_000;
/** A program that T3 does not find may just be getting an update. After this long its plan counts as gone. */
const GONE_MS = 15 * 60_000;
/** A reading of the operator's kit goes before T3's word for this long. */
const READING_MS = 60 * 60_000;

const KEY = 'plans_in_t3_v1';
const planRecord = z.object({
  name: z.string(),
  /** `on` was turned on again, and nobody has signed in to it since. */
  state: z.enum(['in', 'out', 'off', 'on']),
  since: z.string().datetime(),
  /** T3 still called it signed out after a while. That stands until somebody signs in to it or turns it on again. */
  alert: z.literal(true).optional(),
  /** Since when T3 no longer has it, or does not find its program. */
  goneSince: z.string().datetime().optional(),
  /** What the kit read up to this moment counts no more. */
  readingsTo: z.number().optional(),
});
type PlanRecord = z.infer<typeof planRecord>;
/** What T3 last said of each plan, by `machine/plan`. It outlives a restart. One that nobody ever signed in to is not in here. */
const known = z.record(planRecord);
type Known = z.infer<typeof known>;

/** How a plan stands. Null while T3 does not know, which changes nothing. */
function standing({ enabled, installed, status, auth }: Provider): 'in' | 'out' | 'off' | 'gone' | null {
  if (!enabled || status === 'disabled') return 'off';
  // Before T3 has looked, it calls every program missing and gives a warning. An error is its finding.
  if (installed === false && status === 'error') return 'gone';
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
    const at = new Date(now).toISOString();
    const here = `${this.config.t3EnvironmentId}/`;
    const readingsOf = (key: string) => subscriptions.filter((sub) => here + sub.providerId === key);
    const isFresh = (sub: SubscriptionStatus) => now - Date.parse(sub.updatedAt) < READING_MS;
    for (const { environmentId, enabled, connected, providers } of machines) {
      const own = Object.keys(before).filter((key) => key.startsWith(`${environmentId}/`));
      // A machine that is turned off, or has not sent its list, says nothing of its plans.
      if (!enabled || !providers.length) {
        for (const key of own) after[key] = before[key];
        continue;
      }
      const used = providers.filter((plan) => standing(plan) !== 'off');
      const listed = new Map(providers.map((plan) => [`${environmentId}/${plan.instanceId}`, plan]));
      for (const key of new Set([...listed.keys(), ...own])) {
        const was = before[key];
        const plan = listed.get(key);
        const says = plan ? standing(plan) : 'gone';
        if (!plan || says === 'gone') {
          if (was) after[key] = { ...was, goneSince: was.goneSince ?? at };
          continue;
        }
        const wasOff = was?.state === 'off' || was?.state === 'on';
        const state = wasOff && (says === 'out' || says === null) ? 'on' : says ?? was?.state;
        // Nobody ever signed in to it.
        if (!state || (state === 'out' && !was)) continue;
        const since = was?.state === state ? was.since : at;
        const stillOut = connected && says === 'out' && now - Date.parse(since) >= SIGNED_OUT_MS;
        const alert = (state === 'out' && (was?.alert || stillOut)) || (state === 'off' && was?.alert);
        const old = connected && says === 'in' ? readingsOf(key).filter((sub) => sub.state === 'signed_out' && !isFresh(sub)) : [];
        const signedIn = says === 'in' && was?.state === 'out' && was.alert ? now : 0;
        const readingsTo = Math.max(was?.readingsTo ?? 0, signedIn, ...old.map((sub) => Date.parse(sub.updatedAt) || 0));
        after[key] = { name: nameOf(plan, used), state, since, ...(alert ? { alert } : {}), ...(readingsTo ? { readingsTo } : {}) };
      }
    }
    const next = JSON.stringify(after);
    if (next !== (stored ?? '{}')) this.store.setMeta(KEY, next);

    const isGone = ({ goneSince }: PlanRecord) => goneSince !== undefined && now - Date.parse(goneSince) >= GONE_MS;
    const isBefore = (time: string, { readingsTo = 0 }: PlanRecord) => Date.parse(time) <= readingsTo;
    const overrules = (sub: SubscriptionStatus) => {
      const plan = after[here + sub.providerId];
      return sub.state === 'signed_out' && plan !== undefined && (plan.state === 'off' || isGone(plan) || isBefore(sub.updatedAt, plan));
    };
    /** Whether the kit's own readings decide about a plan. They know only those of this computer. */
    const kitSays = (key: string) => readingsOf(key)
      .some((sub) => !overrules(sub) && (sub.state === 'signed_out' || (sub.state !== 'unknown' && isFresh(sub))));
    const on = machines.filter((machine) => machine.enabled);
    const isOut = (key: string, plan: PlanRecord) => plan.state === 'out' && plan.alert === true && !isGone(plan) && !kitSays(key);
    const signedOut = on.flatMap((machine) => Object.entries(after).flatMap(([key, plan]): HealthCheck[] => {
      const own = `${machine.environmentId}/`;
      if (!key.startsWith(own) || !isOut(key, plan)) return [];
      return [{
        id: planCheckId(machine.environmentId, key.slice(own.length)), category: 't3',
        name: on.length > 1 || own !== here ? `${plan.name} on ${machine.name}` : plan.name, state: 'broken',
        summary: 'Signed out in T3.', detail: null, repairHint: 'Sign in to it in T3, under Settings, Providers.',
        lastCheckedAt: machine.toldAt > 0 ? new Date(machine.toldAt).toISOString() : plan.since, lastSuccessAt: plan.since,
      }];
    }));
    // A plan that was signed out and is turned off now is one the person does not use.
    const names = (saidAt: string) => signedOut.some((check) => planMachine(check.id) === this.config.t3EnvironmentId) ||
      Object.entries(after).some(([key, plan]) => key.startsWith(here) && ((plan.state === 'off' && plan.alert) || isBefore(saidAt, plan)));
    return { signedOut, overrules, names };
  }

  private parse(stored: string | null | undefined): Known {
    try { return known.parse(JSON.parse(stored ?? '{}')); } catch { return {}; }
  }
}
