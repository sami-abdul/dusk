import type { MaintenanceModelConfig } from '@dusk/shared/types';
import { t3ProfileOnDisk, t3ProfileProblem } from '../config.js';
import type { OnboardingStore } from '../onboarding/store.js';
import type { RuntimeConfig } from '../types.js';
import type { AutomationService } from './automation.js';

/** The plan that may sort the person's work, with the T3 profile it was picked under, or why none may. */
export type SortingPlan =
  | { plan: MaintenanceModelConfig; profile: string }
  /**
   * `not_agreed`: a plan is picked, but the page did not say then what sorting sends. `off`: tidying is
   * off or paused in Settings, and nothing goes to a plan meanwhile.
   */
  | { plan: null; why: 'no_plan' | 'not_agreed' | 'off' };

export interface SortingPlanDeps {
  config: Pick<RuntimeConfig, 't3DataDir' | 't3BoundEnvironmentId'>;
  onboarding: Pick<OnboardingStore, 'read'>;
  automation: Pick<AutomationService, 'settings' | 'planInUse'>;
}

/**
 * The one place that says whether names of the person's work may go to a plan. Ask before each send,
 * since any window can change the answer. While setup runs, the plan agreed to in it counts already, so
 * the work can be sorted by the time the person comes to it.
 */
export function sortingPlan({ config, onboarding, automation }: SortingPlanDeps): SortingPlan {
  const { enabled, sorting } = automation.settings;
  if (!enabled || t3ProfileProblem(config)) return { plan: null, why: 'off' };
  const profile = t3ProfileOnDisk(config);
  const setup = onboarding.read();
  const agreed = setup.status === 'in_progress' ? setup.preferences.maintenanceConsent : null;
  if (agreed?.profile === profile) {
    return agreed.sorting ? { plan: agreed.plan, profile } : { plan: null, why: 'not_agreed' };
  }
  const plan = automation.planInUse();
  if (!plan) return { plan: null, why: 'no_plan' };
  return sorting ? { plan, profile } : { plan: null, why: 'not_agreed' };
}

/**
 * Answers with what to call after every save that can change which plan may sort. As soon as one may
 * that could not before, `sort` runs, so the work is sorted by the time the person comes to it.
 */
export function sortOnceAgreed(deps: SortingPlanDeps, sort: () => void): () => void {
  // With its profile, since two T3 profiles can each have a plan of the same ID.
  const mayNow = () => {
    const may = sortingPlan(deps);
    return may.plan && `${may.profile} ${may.plan.providerInstanceId}`;
  };
  let before = mayNow();
  return () => {
    const now = mayNow();
    if (now !== null && now !== before) sort();
    before = now;
  };
}
