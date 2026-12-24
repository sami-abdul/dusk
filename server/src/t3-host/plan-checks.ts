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
  /** Empty until its T3 has sent the list. */
  providers: readonly Provider[];
  /** When it did last. */
  toldAt: number;
}

export interface PlanReport {
  /** One check for each plan that is signed out. */
  signedOut: HealthCheck[];
  /**
   * The plans of this computer that nobody has to sign in to, by their ID in T3: those turned off there, and those
   * it calls signed in while the readings of them stopped.
   */
  settled: ReadonlySet<string>;
}

/** What T3 calls a plan that got no name of its own. */
const DRIVERS: Readonly<Record<string, string>> = {
  claudeAgent: 'Claude', codex: 'Codex', gemini: 'Gemini', antigravity: 'Antigravity', cursor: 'Cursor', opencode: 'OpenCode', grok: 'Grok',
};

/** A plan must be signed out for this long before that is an alert. A person who signs in anew, or a T3 that starts, is done sooner. */
const SIGNED_OUT_MS = 60_000;
/** A reading of the operator's kit goes before T3's word for this long. */
const READING_MS = 60 * 60_000;

const KEY = 'plans_signed_in_v1';
/** A plan that was signed in, by `machine/plan`, and since when it is not. */
const known = z.record(z.object({ name: z.string(), out: z.string().datetime().nullable() }));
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
    const settled = new Set<string>();
    const here = ({ environmentId }: MachinePlans) => environmentId === this.config.t3EnvironmentId;
    const readOf = (plan: string) => subscriptions.find((sub) => sub.providerId === plan);
    const isFresh = (sub: SubscriptionStatus) => now - Date.parse(sub.updatedAt) < READING_MS;
    for (const machine of machines) {
      const { environmentId, enabled, providers } = machine;
      const own = `${environmentId}/`;
      if (!enabled || !providers.length) {
        for (const [key, plan] of Object.entries(before)) if (key.startsWith(own)) after[key] = plan;
        continue;
      }
      const used = providers.filter((plan) => standing(plan) !== 'off');
      for (const plan of used) {
        const was = before[own + plan.instanceId];
        const state = standing(plan);
        if (!was && state !== 'in') continue;
        const out = state === 'in' ? null : was.out ?? (state === 'out' ? new Date(now).toISOString() : null);
        after[own + plan.instanceId] = { name: nameOf(plan, used), out };
      }
      if (!here(machine)) continue;
      for (const plan of providers) {
        const read = readOf(plan.instanceId);
        if (!used.includes(plan) || (standing(plan) === 'in' && read && !isFresh(read))) settled.add(plan.instanceId);
      }
    }
    const next = JSON.stringify(after);
    if (next !== (stored ?? '{}')) this.store.setMeta(KEY, next);

    const on = machines.filter((machine) => machine.enabled);
    /** Whether the kit's own reading decides about a plan of this computer. */
    const kitSays = (machine: MachinePlans, plan: string) => {
      const read = here(machine) ? readOf(plan) : undefined;
      return read !== undefined && (read.state === 'signed_out' || (read.state !== 'unknown' && isFresh(read)));
    };
    const signedOut = on.flatMap((machine) => Object.entries(after).flatMap(([key, { name, out }]): HealthCheck[] => {
      const own = `${machine.environmentId}/`;
      const plan = key.slice(own.length);
      if (!out || !key.startsWith(own) || now - Date.parse(out) < SIGNED_OUT_MS || kitSays(machine, plan)) return [];
      return [{
        id: planCheckId(machine.environmentId, plan), category: 't3', name: on.length > 1 || !here(machine) ? `${name} on ${machine.name}` : name, state: 'broken',
        summary: 'Signed out in T3.', detail: null, repairHint: 'Sign in to it in T3, under Settings, Providers.',
        lastCheckedAt: machine.toldAt > 0 ? new Date(machine.toldAt).toISOString() : out, lastSuccessAt: out,
      }];
    }));
    return { signedOut, settled };
  }

  private parse(stored: string | null | undefined): Known {
    try { return known.parse(JSON.parse(stored ?? '{}')); } catch { return {}; }
  }
}
