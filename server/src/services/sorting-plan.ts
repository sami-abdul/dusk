import type { MaintenanceModelConfig } from '@dusk/shared/types';
import { withoutT3 } from '../adapters/t3-install.js';
import { t3ProfileOnDisk, t3ProfileProblem } from '../config.js';
import type { OnboardingStore } from '../onboarding/store.js';
import type { RuntimeConfig } from '../types.js';
import type { AutomationService } from './automation.js';

/** The plan that may sort the person's work, with the T3 profile it was picked under, or why none may. */
export type SortingPlan =
  | { plan: MaintenanceModelConfig; profile: string }
  /**
   * `no_t3`: there is no T3 on this computer, so there is no plan to pick. `not_agreed`: a plan is picked, but the
   * page did not say then what sorting sends. `off`: tidying is off or paused in Settings, and nothing goes to a
   * plan meanwhile.
   */
  | { plan: null; why: 'no_t3' | 'no_plan' | 'not_agreed' | 'off' };

export interface SortingPlanDeps {
  config: Pick<RuntimeConfig, 't3DataDir' | 't3CliBin' | 't3BoundEnvironmentId'>;
  onboarding: Pick<OnboardingStore, 'read'>;
  automation: Pick<AutomationService, 'settings' | 'planInUse'>;
}

/**
 * The one place that says whether names of the person's work may go to a plan. Ask before each send,
 * since any window can change the answer. While setup runs, the plan agreed to in it counts already, so
 * the work can be sorted by the time the person comes to it.
 */
export function sortingPlan({ config, onboarding, automation }: SortingPlanDeps): SortingPlan {
  // Without a T3 there is nothing to pick, to agree to or to turn on
  const none = (why: 'no_plan' | 'not_agreed' | 'off'): SortingPlan => ({ plan: null, why: withoutT3(config) ? 'no_t3' : why });
  const { enabled, sorting } = automation.settings;
  if (!enabled || t3ProfileProblem(config)) return none('off');
  const profile = t3ProfileOnDisk(config);
  const setup = onboarding.read();
  const agreed = setup.status === 'in_progress' ? setup.preferences.maintenanceConsent : null;
  if (agreed?.profile === profile) {
    return agreed.sorting ? { plan: agreed.plan, profile } : none('not_agreed');
  }
  const plan = automation.planInUse();
  if (!plan) return none('no_plan');
  return sorting ? { plan, profile } : none('not_agreed');
}

/**
 * Whether the same plan may still sort with the same model, or none may for the same reason. Two T3 profiles can
 * each have a plan of the same ID, and a pick made before T3 named its profile goes to the first one it names.
 */
function sameSorter(before: SortingPlan, now: SortingPlan): boolean {
  if (!before.plan || !now.plan) return !before.plan && !now.plan && before.why === now.why;
  const { plan, profile } = before;
  return (['providerInstanceId', 'model', 'effort'] as const).every((key) => plan[key] === now.plan[key]) && (profile === now.profile || profile === 'local');
}

/**
 * Answers with what to call after every save that can change which plan may sort. `changed` runs when another
 * plan or model may than before, or none any more. So the work is sorted by the time the person comes to it, and
 * nothing goes on that they turned off.
 */
export function watchSorter(deps: SortingPlanDeps, changed: () => void): () => void {
  let before = sortingPlan(deps);
  return () => {
    const now = sortingPlan(deps);
    const isSame = sameSorter(before, now);
    before = now;
    if (!isSame) changed();
  };
}
