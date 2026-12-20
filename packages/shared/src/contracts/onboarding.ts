/** The five-screen first run. Phase 3 owns this file. */

/** The screens, in the order they are shown. */
export const ONBOARDING_STEPS = [
  'sample_inbox',
  'connect_t3',
  'import_preview',
  'connectors',
  'alerts_and_phone',
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const ONBOARDING_STATUSES = ['not_started', 'in_progress', 'finished', 'dismissed'] as const;
export type OnboardingStatus = (typeof ONBOARDING_STATUSES)[number];

/** Progress, stored on the server so a phone and a desktop see the same state. */
export interface OnboardingState {
  version: 1;
  status: OnboardingStatus;
  currentStep: OnboardingStep;
  completedSteps: OnboardingStep[];
  skippedSteps: OnboardingStep[];
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string | null;
}

/** A fresh state object, safe to change. */
export function createOnboardingState(): OnboardingState {
  return {
    version: 1,
    status: 'not_started',
    currentStep: ONBOARDING_STEPS[0],
    completedSteps: [],
    skippedSteps: [],
    startedAt: null,
    finishedAt: null,
    updatedAt: null,
  };
}
