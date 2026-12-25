import type { PlanProblem } from '@dusk/shared/types';
import type { ProviderCatalogEntry } from '../services/provider-catalog.js';
import type { AutomationSettingsState, MaintenancePlan, TidyingFault } from '../types.js';

/** Who answers in the conversation now, and what is wrong when nobody can. It is the plan that the person picked for tidying. */
export function maintenancePlan({ settings: { enabled, provider, model }, mayAsk, refused, problem = null, covered = false, fault, plans }: {
  settings: Pick<AutomationSettingsState, 'enabled' | 'provider' | 'model'>;
  /** Whether a plan may be asked, as far as that is known without a word from T3. */
  mayAsk: boolean;
  /** Why the T3 folder is not the one that the plan was picked in. */
  refused: string | null;
  /** Why the picked plan cannot be started on this computer, or null when it can. */
  problem?: PlanProblem | null;
  /** Whether another plan can stand in while the picked plan has a problem. */
  covered?: boolean;
  fault: TidyingFault | null;
  plans: readonly ProviderCatalogEntry[];
}): MaintenancePlan {
  const plan = plans.find((one) => one.providerInstanceId === provider);
  const picked = {
    name: provider ? plan?.displayName ?? provider : null,
    provider: plan?.driver ?? null,
    model: model ? plan?.models.find(({ id }) => id === model)?.label ?? model : null,
  };
  if (!mayAsk) {
    if (!provider) return { state: 'none', name: null, provider: null, model: null, line: 'Pick a plan for tidying in Settings. The maintenance agent answers with it.' };
    return { state: 'away', ...picked, line: refused ?? (enabled ? 'Your plan cannot be asked now.' : 'Tidying is off. Turn it on in Settings, and the maintenance agent answers again.') };
  }
  if (problem && !covered) {
    return { state: 'away', ...picked, line: `${problem.reason} Pick another plan.` };
  }
  // Another plan stands in while this one has no room.
  if (fault && !fault.covered) {
    return { state: 'room', ...picked, line: `${fault.plan ? `${picked.name ?? 'Your plan'} has no room now` : 'T3 has your plan no longer'}, and no other plan can answer. Pick one in Settings, or come back later.` };
  }
  return { state: 'ready', ...picked, line: null };
}
