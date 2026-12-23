import {
  ONBOARDING_STEP_IDS,
  type OnboardingStateDto,
  type OnboardingStepId,
} from '@dusk/shared';

// The API records and the rules the server also applies come from the shared contracts.
export {
  ONBOARDING_STEP_COUNT,
  applyClusterOverrides,
  combinePatches,
  defaultOnboardingPreferences,
  isMachineClusterId,
  mergePreferences,
  normalizeClusterLabel,
  onboardingStepNumber,
  resolveClusterOverrides,
  samePlan,
} from '@dusk/shared';
export type {
  AlertPreferences,
  InstallKind,
  MaintenanceConsent,
  MaintenanceModelCandidate,
  MaintenanceModelConfig,
  MobilePairSession,
  OnboardingPreferences,
  OnboardingPreferencesPatch,
  OnboardingStateDto,
  OnboardingStatePatch,
  OnboardingStatus,
  OnboardingStepId,
  QuietHoursConfig,
  ScanPreviewResult,
  TidyingPlans,
  WorkspaceCluster,
  WorkspaceClusterOverride,
} from '@dusk/shared';

const STEP_CRUMBS: Record<OnboardingStepId, string> = {
  sample: 'Sample inbox',
  connect: 'Connect T3',
  import: 'Import threads',
  tidying: 'Tidying plan',
  connectors: 'Connectors',
  alerts: 'Alerts and mobile',
};

/** The screens in order, each with the label the header shows. */
export const ONBOARDING_STEPS: readonly { id: OnboardingStepId; crumb: string }[] = ONBOARDING_STEP_IDS.map((id) => ({
  id,
  crumb: STEP_CRUMBS[id],
}));

/** `first-run` saves as the operator goes; `preview` replays the screens and saves nothing. */
export type OnboardingMode = 'first-run' | 'preview';

/** How a run of the flow ended, for the app shell. */
export interface OnboardingFinish {
  outcome: 'completed' | 'skipped' | 'closed';
  state: OnboardingStateDto | null;
  applied?: boolean;
  applyError?: string | null;
}

export function browserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}
